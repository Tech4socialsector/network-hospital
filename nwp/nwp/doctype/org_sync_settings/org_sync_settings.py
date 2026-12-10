import frappe
from frappe.model.document import Document
from frappe.utils import cint, flt, get_time, now_datetime

# The central site collects this site's records itself (nwp.api.central_fetch),
# signed in as the "User Central Collects With" chosen in these settings.
# Nothing is pushed from here.

# Exactly what leaves this site for central — an explicit allow-list, not
# "every field", so nothing (assessment answers, internal remarks, a
# draft claim) travels by accident just because a new field gets added to
# either doctype later.
REGISTRATION_FIELDS = [
	"patient_id",
	"name1",
	"age",
	"gender",
	"village_name",
	"pincode",
	"state",
	"district",
	"block",
	"hospital_name",
	"organization",
]

CLAIM_FIELDS = [
	"patient_id",
	"name1",
	"gender",
	"age",
	"organization",
	"organization_copy",
	"type_of_service",
	"date_of_visit",
	"date_of_discharge",
	"treating_doctor_name",
	"final_diagnosis",
	"total_actual_final_bill_in_rs",
	"does_it_require_apf_contribution",
	"existing_hospital_contribution",
	"additional_hospital_contribution",
	"patient_contribution_yes",
	"apf_contribution",
	"other_donor_contribution",
	"other_donor_name",
	"invoice_date",
	"invoice_number",
	"approval_status",
	"package_and_service",
	"service_and_rate",
]

CLAIM_FILE_FIELDS = ["upload_prescription", "upload_final_bill"]

# A child table row's own name/parent/idx/etc are this site's own
# bookkeeping — meaningless on the other site, which creates its own child
# rows with its own names when the parent is inserted/updated there.
CHILD_ROW_META_FIELDS = {
	"name",
	"parent",
	"parentfield",
	"parenttype",
	"idx",
	"owner",
	"creation",
	"modified",
	"modified_by",
	"docstatus",
}

# Budgets and disbursements have no approval workflow of their own (unlike
# claims) — every not-yet-pushed row is eligible to push, every run.
BUDGET_FIELDS = [
	"hospital_name",
	"organization_name",
	"date_of_approval",
	"financial_year",
	"start_date",
	"end_date",
	"grant_id",
	"total_budget",
]

DISBURSEMENT_FIELDS = ["date", "hospital_name", "organization", "disbursed_amount"]


# Central never knows how much a doctype holds on an organization's own
# site, only what's actually arrived — this drives the status report
# central collects (central_fetch.get_status_report), covering all 4
# synced doctypes.
STATUS_DOCTYPES = [
	"Patient Registration",
	"Patient Claim Form",
	"Network Hospital Budget",
	"Budget Disbursement",
]
# A backlog of thousands of not-yet-approved claims is normal, not a
# problem to enumerate in full — this caps how many individual pending/
# failed rows travel per doctype; the summary counts (sent via the same
# report) already carry the true totals regardless of this cap.
MAX_STATUS_DETAIL_ROWS = 300


# Money on each synced doctype, added up the same way as the hospital's
# own APF Hospital Programme Dashboard: approved claims only; the default
# hospital share and NWP only on claims NWP supports, other donors only on
# claims it does not. Total bill is the sum of these parts (the page adds
# it). Fixed SQL expressions only — never built from user input.
AMOUNT_SQL = {
	"Patient Claim Form": {
		"hospital": "CASE WHEN does_it_require_apf_contribution = 'Yes' "
		"THEN IFNULL(existing_hospital_contribution, 0) ELSE 0 END",
		"additional": "IFNULL(additional_hospital_contribution, 0)",
		"nwp": "CASE WHEN does_it_require_apf_contribution = 'Yes' THEN IFNULL(apf_contribution, 0) ELSE 0 END",
		"donor": "CASE WHEN does_it_require_apf_contribution = 'No' "
		"THEN IFNULL(other_donor_contribution, 0) ELSE 0 END",
		"patient": "IFNULL(patient_contribution_yes, 0)",
	},
	"Network Hospital Budget": {"approved": "IFNULL(total_budget, 0)"},
	"Budget Disbursement": {"disbursed": "IFNULL(disbursed_amount, 0)"},
}
AMOUNT_WHERE = {"Patient Claim Form": "approval_status = 'Approved'"}
AMOUNT_BUCKETS = ("sent", "pending", "failed")


def amount_report(doctype):
	"""This site's money on one doctype, split the same way as the counts:
	sent to central, waiting, failed, and the total of all three."""
	exprs = AMOUNT_SQL.get(doctype)
	if not exprs:
		return None
	sums = ", ".join(f"SUM({sql}) AS `{key}`" for key, sql in exprs.items())
	# Safe: fixed expressions from AMOUNT_SQL / AMOUNT_WHERE only
	rows = frappe.db.sql(  # nosemgrep
		f"""
		SELECT CASE WHEN pushed_to_central = 1 THEN 'sent'
		            WHEN IFNULL(central_push_error, '') != '' THEN 'failed'
		            ELSE 'pending' END AS bucket, {sums}
		FROM `tab{doctype}`
		WHERE {AMOUNT_WHERE.get(doctype, "1 = 1")}
		GROUP BY bucket
		""",
		as_dict=True,
	)
	out = {bucket: dict.fromkeys(exprs, 0.0) for bucket in AMOUNT_BUCKETS}
	for row in rows:
		out[row.bucket] = {key: flt(row.get(key)) for key in exprs}
	out["total"] = {key: sum(out[b][key] for b in AMOUNT_BUCKETS) for key in exprs}
	return out


def record_amounts(doctype, name):
	"""The same money split for one record (used when central deletes its
	copy, so the amounts deleted stay known)."""
	exprs = AMOUNT_SQL.get(doctype)
	if not exprs:
		return None
	sums = ", ".join(f"IFNULL(SUM({sql}), 0) AS `{key}`" for key, sql in exprs.items())
	# Safe: fixed expressions from AMOUNT_SQL / AMOUNT_WHERE only
	row = frappe.db.sql(  # nosemgrep
		f"SELECT {sums} FROM `tab{doctype}` WHERE name = %s AND {AMOUNT_WHERE.get(doctype, '1 = 1')}",
		(name,),
		as_dict=True,
	)
	return {key: flt((row[0] if row else {}).get(key)) for key in exprs}


DAILY_FREQUENCY = "Daily At A Specific Time"
# A cron schedule only repeats evenly within an hour or a day, so "every N
# minutes" is limited to the values that divide one of those exactly.
ALLOWED_INTERVAL_MINUTES = (15, 20, 30, 60, 120, 180, 240, 360, 480, 720, 1440)


class OrgSyncSettings(Document):
	def on_update(self):
		# Each central collects with its own user, so a new one (e.g. the
		# live central replacing UAT) must get everything, not only what
		# changed since the old central's last collection.
		if self.central_fetch_user and self.has_value_changed("central_fetch_user"):
			_reset_sync_status_for_new_destination()


def _reset_sync_status_for_new_destination():
	"""pushed_to_central only ever means "sent somewhere", never "sent to
	the central collecting right now" — moving to a new central (e.g. from
	UAT to the live one) would otherwise leave every already-"sent" record
	never reaching it, since central only collects not-yet-sent records.
	Flags the whole backlog, across every synced doctype and already-sent
	deletions, to go out again on central's next run."""
	total = 0
	for doctype in STATUS_DOCTYPES:
		names = frappe.get_all(doctype, filters={"pushed_to_central": 1}, pluck="name")
		if names:
			frappe.db.set_value(doctype, {"name": ["in", names]}, "pushed_to_central", 0)
			total += len(names)

	deletion_names = frappe.get_all("Org Sync Deletion", filters={"sent_to_central": 1}, pluck="name")
	if deletion_names:
		frappe.db.set_value("Org Sync Deletion", {"name": ["in", deletion_names]}, "sent_to_central", 0)

	frappe.db.commit()
	frappe.msgprint(
		f"{total} already-synced record(s) (plus any deletions) will go to central again on its "
		"next run. Records central already has are updated, not duplicated.",
		title="Everything will be sent again",
		indicator="blue",
	)


@frappe.whitelist(methods=["POST"])
def resend_all():
	"""Marks every record to go to central again — for a new central that
	collects with the same user as the old one, which on_update can't
	notice on its own."""
	frappe.has_permission("Org Sync Settings", "write", throw=True)
	_reset_sync_status_for_new_destination()


def _supported_interval(minutes):
	"""The largest allowed interval not above the one set (never below the
	smallest) — so an older saved value like 45 still gets a real schedule
	(30) instead of no schedule at all."""
	minutes = cint(minutes) or 60
	return max((m for m in ALLOWED_INTERVAL_MINUTES if m <= minutes), default=ALLOWED_INTERVAL_MINUTES[0])


def daily_cron(sync_time):
	sync_time = get_time(sync_time)
	return f"{sync_time.minute} {sync_time.hour} * * *"


def interval_cron(minutes):
	"""Cron for "every N minutes". Shared by Org Sync, HMIS Sync and the
	central fetch, so all three repeat the same way."""
	minutes = _supported_interval(minutes)
	if minutes < 60:
		return f"*/{minutes} * * * *"
	if minutes == 60:
		return "0 * * * *"
	if minutes == 1440:
		return "0 0 * * *"
	return f"0 */{minutes // 60} * * *"


def _excluded_field_names(rows):
	"""Which fieldnames a Table MultiSelect's rows resolve to — read fresh
	from Org Sync Settings every run, never cached, so a change here takes
	effect on the very next push (or the very next load of the
	transparency page) without needing a code change or redeploy."""
	if not rows:
		return set()
	labels = {row.shareable_field for row in rows}
	fields = frappe.get_all(
		"Org Sync Shareable Field", filters={"name": ["in", list(labels)]}, fields=["field_name"]
	)
	return {f.field_name for f in fields}


def excluded_registration_field_names(settings):
	return _excluded_field_names(settings.excluded_registration_fields)


def excluded_claim_field_names(settings):
	return _excluded_field_names(settings.excluded_claim_fields)


def _mark_dirty_if_shared_field_changed(doc, fields):
	"""An edit to a field we actually share, made AFTER the record already
	pushed, would otherwise sit on central forever unchanged — central has
	no way to know the organization's own copy moved on. Flips the record
	back to not-yet-pushed so the very next scheduled run re-sends it with
	the correction. Uses db_set (not doc.save()) so this doesn't recurse
	back into on_update, and doesn't touch `modified`/`modified_by`, since
	this is a side-effect of the real edit, not a new edit of its own."""
	if not doc.get("pushed_to_central") or doc.is_new():
		return
	if not any(doc.has_value_changed(f) for f in fields if doc.meta.has_field(f)):
		return
	doc.db_set("pushed_to_central", 0, update_modified=False)
	doc.db_set("central_push_error", "", update_modified=False)


def mark_registration_dirty(doc, method=None):
	_mark_dirty_if_shared_field_changed(doc, REGISTRATION_FIELDS)


def mark_claim_dirty(doc, method=None):
	_mark_dirty_if_shared_field_changed(doc, CLAIM_FIELDS + CLAIM_FILE_FIELDS)


def mark_budget_dirty(doc, method=None):
	_mark_dirty_if_shared_field_changed(doc, BUDGET_FIELDS)


def mark_disbursement_dirty(doc, method=None):
	_mark_dirty_if_shared_field_changed(doc, DISBURSEMENT_FIELDS)


def log_deletion_for_sync(doc, method=None):
	"""A record deleted here after it already reached central would
	otherwise leave a stale copy on central forever — this sync only ever
	pushed new/changed data, nothing ever told central a record was gone.
	Only logs it if central actually has a copy to remove (central_pushed_at
	set at some point); a record deleted before it ever synced needs no
	message sent anywhere."""
	if not doc.get("central_pushed_at"):
		return
	frappe.get_doc(
		{
			"doctype": "Org Sync Deletion",
			"reference_doctype": doc.doctype,
			"record_name": doc.name,
		}
	).insert(ignore_permissions=True)


def _validate_files(doc, file_fields):
	"""Checked and must raise BEFORE anything is sent to central — a file
	problem has to block the claim's entire push, not just its own file
	field. Run too late (after the main record already pushed, which is
	how this worked originally), a wrong file value still left the rest
	of the claim's data sitting on central even though the push as a
	whole showed "Failed" locally — a quiet partial success masquerading
	as a full failure. Pure validation, no network calls, so it's safe to
	run first."""
	for fieldname in file_fields:
		file_url = doc.get(fieldname)
		if not file_url:
			# Genuinely blank is "nothing uploaded yet", not bad data —
			# allowed through same as always.
			continue
		if not frappe.db.exists("File", {"file_url": file_url}):
			# Seen in real data: a bad import once put something that
			# isn't a real file path (e.g. a date) into an attachment
			# field.
			label = doc.meta.get_label(fieldname)
			frappe.throw(
				f"'{label}' does not have a valid file attached (found {file_url!r} instead of "
				f"a real document). Please re-upload the correct file on this claim before it "
				f"can sync to central."
			)


def shared_fields(settings):
	"""The fields this organization shares with central, after its own
	"Fields Not Shared With Central" choices — the same lists whether this
	site pushes or central collects (nwp.api.central_fetch)."""
	excluded_registration = excluded_registration_field_names(settings)
	excluded_claim = excluded_claim_field_names(settings)
	return {
		"Patient Registration": ([f for f in REGISTRATION_FIELDS if f not in excluded_registration], []),
		"Patient Claim Form": (
			[f for f in CLAIM_FIELDS if f not in excluded_claim],
			[f for f in CLAIM_FILE_FIELDS if f not in excluded_claim],
		),
		"Network Hospital Budget": (BUDGET_FIELDS, []),
		"Budget Disbursement": (DISBURSEMENT_FIELDS, []),
	}


def build_payload(doc, fields):
	payload = {}
	for f in fields:
		value = doc.get(f)
		if isinstance(value, list):
			# A child table field (e.g. the claim's own Service List and
			# Percentage rows) — only the real data fields travel across.
			value = [
				{k: v for k, v in row.as_dict().items() if k not in CHILD_ROW_META_FIELDS} for row in value
			]
		payload[f] = value
	return payload


def status_detail_reason(doctype, row):
	if row.get("central_push_error"):
		return row["central_push_error"][:500]
	if doctype == "Patient Claim Form" and row.get("approval_status") != "Approved":
		return "Not yet approved on their own site — only Approved claims go to central"
	return "Waiting for central's next collection"


def _collect_status_report():
	"""Central-side visibility into what THIS site holds, independent of
	what's actually reached central — the summary counts always cover
	every record, while the individual pending/failed rows are capped
	(MAX_STATUS_DETAIL_ROWS) since a large not-yet-approved backlog is
	normal, not something to enumerate in full."""
	summaries = []
	details = []
	for doctype in STATUS_DOCTYPES:
		total = frappe.db.count(doctype)
		sent = frappe.db.count(doctype, {"pushed_to_central": 1})
		failed = frappe.db.count(doctype, {"pushed_to_central": 0, "central_push_error": ["is", "set"]})
		pending = total - sent - failed
		summaries.append(
			{
				"reference_doctype": doctype,
				"total": total,
				"sent": sent,
				"pending": pending,
				"failed": failed,
				"amounts": amount_report(doctype),
			}
		)

		fields = ["name", "central_push_error"]
		if doctype == "Patient Claim Form":
			fields.append("approval_status")
		rows = frappe.get_all(
			doctype,
			filters={"pushed_to_central": 0},
			fields=fields,
			order_by="modified desc",
			limit_page_length=MAX_STATUS_DETAIL_ROWS,
		)
		for row in rows:
			details.append(
				{
					"reference_doctype": doctype,
					"record_name": row.name,
					"status": "Failed" if row.get("central_push_error") else "Pending",
					"reason": status_detail_reason(doctype, row),
				}
			)
	return summaries, details


def _log_run(result):
	pushed_anything = (
		result["registrations_pushed"]
		or result["claims_pushed"]
		or result["budgets_pushed"]
		or result["disbursements_pushed"]
		or result["deletions_pushed"]
	)
	status = (
		"Success" if not result["failed_count"] else ("Failed" if not pushed_anything else "Partial Failure")
	)
	frappe.get_doc(
		{
			"doctype": "Org Sync Log",
			"run_at": now_datetime(),
			"status": status,
			"registrations_pushed": result["registrations_pushed"],
			"claims_pushed": result["claims_pushed"],
			"budgets_pushed": result["budgets_pushed"],
			"disbursements_pushed": result["disbursements_pushed"],
			"deletions_pushed": result["deletions_pushed"],
			"failed_count": result["failed_count"],
			"summary": result["summary"],
		}
	).insert(ignore_permissions=True)
	return status
