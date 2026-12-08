import time

import frappe
import requests
from frappe.model.document import Document
from frappe.utils import cint, get_time, now_datetime

# The central site's own receiving endpoint. Called by its full dotted
# path (not a bare short name) — a bare name only resolves for a Server
# Script's own "API Method" field, not a real whitelisted function like
# this one, which every central site in use so far has installed as the
# real app rather than a Server Script workaround.
RECEIVE_RECORD_METHOD = "nwp.api.org_sync.receive_record"
DELETE_RECORD_METHOD = "nwp.api.org_sync.delete_record"
REPORT_STATUS_METHOD = "nwp.api.org_sync.report_sync_status"
# upload_file and frappe.client.set_value are Frappe's own standard,
# always-available endpoints — used for file attachments specifically,
# since those still can't travel inside the main JSON payload (kept
# consistent regardless of how central runs its own receiving endpoint).
UPLOAD_FILE_METHOD = "upload_file"
SET_VALUE_METHOD = "frappe.client.set_value"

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
# site, only what's actually arrived — this drives the separate "status
# report" push (_push_status_report), covering all 4 synced doctypes
# regardless of their own push mechanics.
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

# The automatic push runs as its own Scheduled Job Type, created from Org
# Sync Settings (see sync_scheduled_job) — not from hooks.py, since its
# timing is whatever each organization picks, not one fixed schedule.
SCHEDULED_JOB_METHOD = "nwp.nwp.doctype.org_sync_settings.org_sync_settings.run_scheduled_push"
# One RQ job id shared by the scheduled push and Run Now, so a second push
# is never started while one is still queued or running.
PUSH_JOB_ID = "nwp_org_sync_push"
DAILY_FREQUENCY = "Daily At A Specific Time"
# A cron schedule only repeats evenly within an hour or a day, so "every N
# minutes" is limited to the values that divide one of those exactly.
ALLOWED_INTERVAL_MINUTES = (15, 20, 30, 60, 120, 180, 240, 360, 480, 720, 1440)
# Org Sync Settings.sync_mode value for an organization whose data the
# central site collects itself (nwp.api.central_fetch). Such a site never
# pushes on its own, so the same records can't travel both ways at once.
FETCH_MODE = "Central Fetches From This Site"


def is_fetch_mode(settings=None):
	if settings is None:
		return frappe.db.get_single_value("Org Sync Settings", "sync_mode") == FETCH_MODE
	return settings.get("sync_mode") == FETCH_MODE


class OrgSyncSettings(Document):
	def validate(self):
		if (
			self.enable_sync
			and self.sync_frequency != DAILY_FREQUENCY
			and cint(self.poll_interval_minutes) not in ALLOWED_INTERVAL_MINUTES
		):
			frappe.throw(
				frappe._(
					"Poll Interval must be one of: {0} minutes, so the sync can repeat at exactly that interval."
				).format(", ".join(str(m) for m in ALLOWED_INTERVAL_MINUTES))
			)

	def on_update(self):
		# central_url/api_key identify WHICH central this site talks to —
		# api_secret alone changing is just a credential rotation for the
		# SAME central, not a new destination, so that alone doesn't
		# trigger this.
		if self.has_value_changed("central_url") or self.has_value_changed("api_key"):
			_reset_sync_status_for_new_destination()
		sync_scheduled_job()


def _reset_sync_status_for_new_destination():
	"""pushed_to_central only ever means "sent somewhere", never "sent to
	the central this site is pointed at right now" — switching Central
	Site URL/API Key (e.g. from a UAT central to the real live one) would
	otherwise leave every already-"sent" record silently never reaching
	the new destination at all, since the next run only looks for
	not-yet-pushed records. Flags the whole backlog, across every synced
	doctype and already-sent deletions, to go out again on the next run."""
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
		f"Central Site URL/API Key changed — {total} already-synced record(s) (plus any pending "
		"deletions) have been flagged to resend to the new destination on the next sync run.",
		title="Sync destination changed",
		indicator="blue",
	)


def _supported_interval(minutes):
	"""The largest allowed interval not above the one set (never below the
	smallest) — so an older saved value like 45 still gets a real schedule
	(30) instead of no schedule at all."""
	minutes = cint(minutes) or 60
	return max((m for m in ALLOWED_INTERVAL_MINUTES if m <= minutes), default=ALLOWED_INTERVAL_MINUTES[0])


def _sync_cron(settings):
	if settings.sync_frequency == DAILY_FREQUENCY:
		sync_time = get_time(settings.sync_time or "05:00:00")
		return f"{sync_time.minute} {sync_time.hour} * * *"

	minutes = _supported_interval(settings.poll_interval_minutes)
	if minutes < 60:
		return f"*/{minutes} * * * *"
	if minutes == 60:
		return "0 * * * *"
	if minutes == 1440:
		return "0 0 * * *"
	return f"0 */{minutes // 60} * * *"


def _get_or_create_scheduler_event():
	"""bench migrate deletes every Scheduled Job Type that isn't listed in
	hooks.py — unless it's linked to a Scheduler Event (Frappe's own
	clear_events), so this link is what keeps the job alive across deploys."""
	name = frappe.db.get_value("Scheduler Event", {"method": SCHEDULED_JOB_METHOD})
	if name:
		return name
	event = frappe.get_doc(
		{
			"doctype": "Scheduler Event",
			"scheduled_against": "Org Sync Settings",
			"method": SCHEDULED_JOB_METHOD,
		}
	).insert(ignore_permissions=True)
	return event.name


def sync_scheduled_job():
	"""Creates, updates or removes the one Scheduled Job Type that runs the
	push at exactly the time chosen in Org Sync Settings. Safe to call any
	number of times — writes nothing when the job already matches. Runs on
	every settings save, after every migrate, and hourly as a self-check, so
	the job is put back even if something removed it."""
	settings = frappe.get_single("Org Sync Settings")
	job_name = frappe.db.get_value("Scheduled Job Type", {"method": SCHEDULED_JOB_METHOD})

	if not settings.enable_sync or is_fetch_mode(settings):
		# Central collects from a fetch-mode site on central's own schedule,
		# so this site's push schedule is removed.
		if job_name:
			frappe.delete_doc("Scheduled Job Type", job_name, ignore_permissions=True)
		return

	cron = _sync_cron(settings)
	event = _get_or_create_scheduler_event()

	if job_name:
		job = frappe.get_doc("Scheduled Job Type", job_name)
		if job.frequency == "Cron" and job.cron_format == cron and job.scheduler_event == event:
			return
		job.frequency = "Cron"
		job.cron_format = cron
		job.scheduler_event = event
		job.save(ignore_permissions=True)
		return

	frappe.get_doc(
		{
			"doctype": "Scheduled Job Type",
			"method": SCHEDULED_JOB_METHOD,
			"frequency": "Cron",
			"cron_format": cron,
			"scheduler_event": event,
			"create_log": 1,
		}
	).insert(ignore_permissions=True)


def run_scheduled_push():
	"""What the scheduled job calls. Hands the push to the long queue (up to
	an hour): the scheduler itself runs jobs on the default queue, whose
	5-minute limit a large backlog can exceed."""
	if not frappe.db.get_single_value("Org Sync Settings", "enable_sync") or is_fetch_mode():
		return
	frappe.enqueue(
		scheduled_push, queue="long", timeout=3600, job_id=PUSH_JOB_ID, deduplicate=True, scheduled=True
	)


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


def _auth_headers(settings):
	api_secret = settings.get_password("api_secret", raise_exception=False)
	# No Expect header here on purpose — `requests` never sends one of its
	# own accord (confirmed by inspecting the raw request on the wire), so
	# explicitly setting "Expect": "" doesn't suppress anything; it just
	# puts a literal blank Expect header on every request, which is what
	# was actually causing some servers to reject the push with a 417
	# Expectation Failed in the first place.
	return {"Authorization": f"token {settings.api_key}:{api_secret}"}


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


def _upload_files(settings, doctype, central_name, doc, file_fields):
	"""Sends each attached file through Frappe's own standard, always-
	available file-upload endpoint — never through our custom JSON payload,
	since a Server Script (what central runs when it doesn't have this app
	installed) can't decode base64 content at all. Uploading alone only
	creates the File record; it doesn't link it back to the parent's own
	field (confirmed — same standard endpoint the Desk UI itself uses), so
	a second, equally standard call sets that field explicitly. Files are
	already known-valid by the time this runs — _validate_files() checked
	before the main record was ever pushed."""
	upload_url = settings.central_url.rstrip("/") + f"/api/method/{UPLOAD_FILE_METHOD}"
	set_value_url = settings.central_url.rstrip("/") + f"/api/method/{SET_VALUE_METHOD}"

	for fieldname in file_fields:
		file_url = doc.get(fieldname)
		if not file_url:
			continue
		file_doc = frappe.get_doc("File", {"file_url": file_url})
		content = file_doc.get_content()
		if isinstance(content, str):
			content = content.encode("utf-8")

		response = requests.post(
			upload_url,
			files={"file": (file_doc.file_name, content)},
			data={
				"doctype": doctype,
				"docname": central_name,
				"fieldname": fieldname,
				"is_private": 1,
			},
			headers=_auth_headers(settings),
			timeout=60,
		)
		response.raise_for_status()
		uploaded_file_url = response.json().get("message", {}).get("file_url")

		response = requests.post(
			set_value_url,
			data={
				"doctype": doctype,
				"name": central_name,
				"fieldname": fieldname,
				"value": uploaded_file_url,
			},
			headers=_auth_headers(settings),
			timeout=30,
		)
		response.raise_for_status()


def _extract_error_message(response):
	"""Frappe's own error responses carry the real, specific reason in
	the response body (usually under _server_messages) — requests' own
	HTTPError string never includes it, only the generic status line."""
	try:
		body = response.json()
	except ValueError:
		return (response.text or str(response.status_code))[:500]

	server_messages = body.get("_server_messages")
	if server_messages:
		try:
			parsed = [frappe.parse_json(m).get("message", m) for m in frappe.parse_json(server_messages)]
			if parsed:
				return " | ".join(parsed)
		except Exception:
			pass

	return body.get("exception") or body.get("message") or str(response.status_code)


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


def _push(settings, doctype, name, fields, file_fields=None, source_prid=None):
	doc = frappe.get_doc(doctype, name)
	if file_fields:
		# Must happen before any network call — a bad file blocks the
		# WHOLE push, not just its own field (see _validate_files).
		_validate_files(doc, file_fields)
	payload = build_payload(doc, fields)

	body = {"doctype": doctype, "source_name": name, "data": payload}
	if source_prid:
		# The claim's own linked registration, by its ORG-side name — not
		# meaningful to central on its own, but lets central look up which
		# of ITS OWN registration copies (same source_org) to link this
		# claim to, instead of blindly reusing the org's prid value.
		body["source_prid"] = source_prid

	url = settings.central_url.rstrip("/") + f"/api/method/{RECEIVE_RECORD_METHOD}"
	# frappe.as_json(), not json=body — a Date/Datetime field (e.g.
	# date_of_visit) comes back from doc.get() as a real Python date
	# object, which plain json.dumps() (what requests' own json= uses)
	# can't serialize at all; Frappe's own as_json() already knows how.
	headers = {**_auth_headers(settings), "Content-Type": "application/json"}
	data = frappe.as_json(body)

	# Up to 3 attempts with a fresh connection each time ("Connection:
	# close") — cheap insurance against an occasional real network blip,
	# though the actual cause of most failures turned out to be a real
	# validation error (see _resolve_claim_links), not a transient one.
	last_error = None
	for attempt in range(3):
		try:
			response = requests.post(url, data=data, headers={**headers, "Connection": "close"}, timeout=30)
			response.raise_for_status()
			break
		except requests.exceptions.HTTPError as e:
			# requests' own HTTPError message ("417 Client Error: ...")
			# never includes the response BODY — which is exactly where
			# Frappe puts the real, specific reason for the failure. This
			# is what kept the actual cause hidden for a long time.
			last_error = Exception(_extract_error_message(e.response) if e.response is not None else str(e))
			if e.response is not None and e.response.status_code == 417 and attempt < 2:
				time.sleep(2)
				continue
			raise last_error
	else:
		raise last_error

	result = response.json().get("message", {})
	if not result.get("ok"):
		raise Exception(result.get("error") or "Central site rejected the record.")

	if file_fields:
		_upload_files(settings, doctype, result["name"], doc, file_fields)


def _notify_progress(notify_user, done, total):
	if not notify_user or not total:
		return
	frappe.publish_realtime(
		"progress",
		{
			"title": "Pushing to central",
			"progress": [done, total],
			"description": f"{done} of {total} records processed",
		},
		user=notify_user,
	)


def _push_unsent_simple(settings, doctype, fields, notify_user, done_steps, total_steps):
	"""Pushes every not-yet-pushed row of a doctype that — unlike claims —
	has no approval gate and no dependency on another record already being
	on central (budgets and disbursements are both this simple: just push
	whatever hasn't gone yet)."""
	pushed = 0
	errors = []
	names = frappe.get_all(doctype, filters={"pushed_to_central": 0}, pluck="name")

	for i, name in enumerate(names):
		if i % 50 == 0:
			frappe.db.commit()
		done_steps += 1
		_notify_progress(notify_user, done_steps, total_steps)
		try:
			_push(settings, doctype, name, fields)
			frappe.db.set_value(
				doctype,
				name,
				{"pushed_to_central": 1, "central_push_error": "", "central_pushed_at": now_datetime()},
			)
			pushed += 1
		except Exception as e:
			frappe.db.set_value(doctype, name, "central_push_error", str(e)[:2000])
			errors.append(f"{doctype} {name}: FAILED")

	return pushed, done_steps, errors


def _push_deletions(settings, notify_user, done_steps, total_steps):
	"""Tells central to remove its own copy of anything deleted here after
	it already synced — this sync otherwise only ever pushes new/changed
	data, so a deletion would silently leave a stale copy on central
	forever with nothing to ever clean it up."""
	pending = frappe.get_all(
		"Org Sync Deletion",
		filters={"sent_to_central": 0},
		fields=["name", "reference_doctype", "record_name", "owner"],
	)
	url = settings.central_url.rstrip("/") + f"/api/method/{DELETE_RECORD_METHOD}"
	sent = 0
	errors = []

	for i, d in enumerate(pending):
		if i % 50 == 0:
			frappe.db.commit()
		done_steps += 1
		_notify_progress(notify_user, done_steps, total_steps)
		try:
			response = requests.post(
				url,
				# The Org Sync Deletion row is created by the user who deleted
				# the record (in its on_trash hook), so its owner is who deleted it.
				data={
					"doctype": d.reference_doctype,
					"source_name": d.record_name,
					"deleted_by": frappe.utils.get_fullname(d.owner),
				},
				headers={**_auth_headers(settings), "Connection": "close"},
				timeout=30,
			)
			response.raise_for_status()
			result = response.json().get("message", {})
			if not result.get("ok"):
				raise Exception(result.get("error") or "Central site rejected the delete.")
			frappe.db.set_value(
				"Org Sync Deletion", d.name, {"sent_to_central": 1, "central_delete_error": ""}
			)
			sent += 1
		except Exception as e:
			frappe.db.set_value("Org Sync Deletion", d.name, "central_delete_error", str(e)[:2000])
			errors.append(f"{d.reference_doctype} {d.record_name}: delete FAILED")

	return sent, done_steps, errors


def status_detail_reason(doctype, row):
	if row.get("central_push_error"):
		return row["central_push_error"][:500]
	if doctype == "Patient Claim Form" and row.get("approval_status") != "Approved":
		return "Not yet approved on their own site — only Approved claims are pushed"
	return "Awaiting next scheduled run"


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
			{"reference_doctype": doctype, "total": total, "sent": sent, "pending": pending, "failed": failed}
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


def _push_status_report(settings):
	"""Best-effort only — a failure here must never break the real data
	push above it, since this is pure visibility for central, nothing
	central's own data depends on."""
	try:
		summaries, details = _collect_status_report()
		url = settings.central_url.rstrip("/") + f"/api/method/{REPORT_STATUS_METHOD}"
		response = requests.post(
			url,
			data=frappe.as_json({"summaries": summaries, "details": details}),
			headers={**_auth_headers(settings), "Content-Type": "application/json", "Connection": "close"},
			timeout=30,
		)
		response.raise_for_status()
	except Exception:
		frappe.log_error(title="Org Sync: status report to central failed")


def push_approved_records(settings=None, notify_user=None):
	"""Pushes every not-yet-pushed, Approved Patient Claim Form (and the
	Patient Registration it links to) to the central site, plus every
	not-yet-pushed Network Hospital Budget and Budget Disbursement row (no
	approval gate on those — they push every run). Registrations go first,
	since a claim's own push assumes its registration already exists on
	central."""
	settings = settings or frappe.get_single("Org Sync Settings")
	excluded_registration = excluded_registration_field_names(settings)
	excluded_claim = excluded_claim_field_names(settings)
	registration_fields = [f for f in REGISTRATION_FIELDS if f not in excluded_registration]
	claim_fields = [f for f in CLAIM_FIELDS if f not in excluded_claim]
	claim_file_fields = [f for f in CLAIM_FILE_FIELDS if f not in excluded_claim]

	pushed_registrations = pushed_claims = 0
	errors = []

	claims = frappe.get_all(
		"Patient Claim Form",
		filters={"approval_status": "Approved", "pushed_to_central": 0},
		fields=["name", "prid"],
	)

	registration_names = list({c.prid for c in claims if c.prid})
	budget_count = frappe.db.count("Network Hospital Budget", filters={"pushed_to_central": 0})
	disbursement_count = frappe.db.count("Budget Disbursement", filters={"pushed_to_central": 0})
	deletion_count = frappe.db.count("Org Sync Deletion", filters={"sent_to_central": 0})
	total_steps = len(registration_names) + len(claims) + budget_count + disbursement_count + deletion_count
	done_steps = 0

	for i, reg_name in enumerate(registration_names):
		if i % 50 == 0:
			# Commit as we go, not just once at the very end — a large
			# backlog can take long enough that the job gets stopped
			# before finishing; without this, none of that work would be
			# saved even though it genuinely succeeded.
			frappe.db.commit()
		done_steps += 1
		_notify_progress(notify_user, done_steps, total_steps)
		if frappe.db.get_value("Patient Registration", reg_name, "pushed_to_central"):
			continue
		try:
			_push(settings, "Patient Registration", reg_name, registration_fields)
			frappe.db.set_value(
				"Patient Registration",
				reg_name,
				{"pushed_to_central": 1, "central_push_error": "", "central_pushed_at": now_datetime()},
			)
			pushed_registrations += 1
		except Exception as e:
			# str(e) is the actual reason ("A Patient Registration with
			# Patient ID 'X' already exists.", a timeout, an HTTP error,
			# etc) — frappe.get_traceback()[:140] kept only the stack
			# trace's opening file-path lines and cut off before the
			# message itself, which is always at the end, leaving nothing
			# actionable on screen.
			frappe.db.set_value("Patient Registration", reg_name, "central_push_error", str(e)[:2000])
			errors.append(f"Patient Registration {reg_name}: FAILED")

	for i, c in enumerate(claims):
		if i % 50 == 0:
			frappe.db.commit()
		done_steps += 1
		_notify_progress(notify_user, done_steps, total_steps)
		if c.prid and frappe.db.get_value("Patient Registration", c.prid, "central_push_error"):
			# This claim's own registration just failed to push — pushing
			# the claim now would arrive with no registration to link to
			# on central. Skip it this run; picked up automatically once
			# the registration push succeeds.
			continue
		try:
			_push(settings, "Patient Claim Form", c.name, claim_fields, claim_file_fields, source_prid=c.prid)
			frappe.db.set_value(
				"Patient Claim Form",
				c.name,
				{"pushed_to_central": 1, "central_push_error": "", "central_pushed_at": now_datetime()},
			)
			pushed_claims += 1
		except Exception as e:
			frappe.db.set_value("Patient Claim Form", c.name, "central_push_error", str(e)[:2000])
			errors.append(f"Patient Claim Form {c.name}: FAILED")

	pushed_budgets, done_steps, budget_errors = _push_unsent_simple(
		settings, "Network Hospital Budget", BUDGET_FIELDS, notify_user, done_steps, total_steps
	)
	errors += budget_errors

	pushed_disbursements, done_steps, disbursement_errors = _push_unsent_simple(
		settings, "Budget Disbursement", DISBURSEMENT_FIELDS, notify_user, done_steps, total_steps
	)
	errors += disbursement_errors

	pushed_deletions, done_steps, deletion_errors = _push_deletions(
		settings, notify_user, done_steps, total_steps
	)
	errors += deletion_errors

	_push_status_report(settings)

	frappe.db.commit()
	summary = (
		f"Patient Registration: {pushed_registrations} pushed | Patient Claim Form: {pushed_claims} pushed"
		f" | Network Hospital Budget: {pushed_budgets} pushed | Budget Disbursement: {pushed_disbursements} pushed"
		f" | Deletions: {pushed_deletions} sent"
	)
	if errors:
		# The full reason for each failure is already saved on that record's
		# own central_push_error field — this is just a short recap for the
		# run history, so it must stay well under the column's limit even
		# when hundreds or thousands of records fail in one run.
		shown = errors[:20]
		summary += " | " + " | ".join(shown)
		if len(errors) > len(shown):
			summary += f" | ...and {len(errors) - len(shown)} more"
	summary = summary[:60000]
	# A short, one-line version for "Last Run Status" on the settings form
	# itself — just the counts, nothing to scroll through. Full detail
	# (per-record reasons) belongs in Central Sync Status / Org Sync Log,
	# not repeated here.
	short_summary = (
		f"Patient Registration: {pushed_registrations} pushed | Patient Claim Form: {pushed_claims} pushed"
		f" | Budget: {pushed_budgets} pushed | Disbursement: {pushed_disbursements} pushed"
		f" | Deletions: {pushed_deletions} sent"
	)
	if errors:
		short_summary += f" | {len(errors)} failed"
	return {
		"registrations_pushed": pushed_registrations,
		"deletions_pushed": pushed_deletions,
		"claims_pushed": pushed_claims,
		"budgets_pushed": pushed_budgets,
		"disbursements_pushed": pushed_disbursements,
		"failed_count": len(errors),
		"summary": summary,
		"short_summary": short_summary,
	}


@frappe.whitelist(methods=["POST"])
def run_now():
	"""Queues the push instead of running it inline — with a large backlog,
	each record needs a real network round-trip to central, so running
	this directly in the web request that the Run Now button triggers can
	easily take longer than the browser/server will wait for, showing as
	a timeout even though the work would have kept going. Running in the
	background removes that limit entirely; check Central Sync Status or
	Org Sync Log shortly afterward for the result."""
	frappe.only_for("System Manager")
	if is_fetch_mode():
		return "This site is set so central collects its data — use Fetch Now on the central site instead."
	job = frappe.enqueue(
		scheduled_push,
		queue="long",
		timeout=3600,
		job_id=PUSH_JOB_ID,
		deduplicate=True,
		manual=True,
		notify_user=frappe.session.user,
	)
	if not job:
		return "A sync is already running — check Central Sync Status / Org Sync Log shortly for the result."
	return "Sync queued — watch the progress bar, or check Central Sync Status / Org Sync Log shortly for the result."


@frappe.whitelist()
def retry_failed_slowly():
	"""Diagnostic/recovery tool for records still failing after a normal
	run — re-attempts only those, one at a time, with a real pause
	between each, well away from the speed of a big bulk push. Tells
	apart "these specific records have a genuine, lasting problem" from
	"sending this many requests this fast is itself what central/its
	infrastructure doesn't like" — the two look identical in a bulk
	run's results, but call for completely different fixes."""
	frappe.only_for("System Manager")
	if is_fetch_mode():
		return (
			"This site is set so central collects its data — central retries failed records on every fetch."
		)
	frappe.enqueue(_retry_failed_slowly, queue="long", timeout=3600, notify_user=frappe.session.user)
	return "Retrying currently-failing records slowly, one at a time — watch the progress bar for the result."


def _retry_failed_slowly(notify_user=None):
	settings = frappe.get_single("Org Sync Settings")
	if not settings.enable_sync or is_fetch_mode(settings):
		return
	excluded_registration = excluded_registration_field_names(settings)
	excluded_claim = excluded_claim_field_names(settings)
	registration_fields = [f for f in REGISTRATION_FIELDS if f not in excluded_registration]
	claim_fields = [f for f in CLAIM_FIELDS if f not in excluded_claim]
	claim_file_fields = [f for f in CLAIM_FILE_FIELDS if f not in excluded_claim]

	failing_regs = frappe.get_all(
		"Patient Registration",
		filters={"pushed_to_central": 0, "central_push_error": ["is", "set"]},
		pluck="name",
	)
	failing_claims = frappe.get_all(
		"Patient Claim Form",
		filters={"pushed_to_central": 0, "central_push_error": ["is", "set"]},
		fields=["name", "prid"],
	)

	total = len(failing_regs) + len(failing_claims)
	done = succeeded = 0

	for reg_name in failing_regs:
		done += 1
		_notify_progress(notify_user, done, total)
		try:
			_push(settings, "Patient Registration", reg_name, registration_fields)
			frappe.db.set_value(
				"Patient Registration",
				reg_name,
				{"pushed_to_central": 1, "central_push_error": "", "central_pushed_at": now_datetime()},
			)
			succeeded += 1
		except Exception as e:
			frappe.db.set_value("Patient Registration", reg_name, "central_push_error", str(e)[:2000])
		frappe.db.commit()
		time.sleep(5)

	for c in failing_claims:
		done += 1
		_notify_progress(notify_user, done, total)
		try:
			_push(settings, "Patient Claim Form", c.name, claim_fields, claim_file_fields, source_prid=c.prid)
			frappe.db.set_value(
				"Patient Claim Form",
				c.name,
				{"pushed_to_central": 1, "central_push_error": "", "central_pushed_at": now_datetime()},
			)
			succeeded += 1
		except Exception as e:
			frappe.db.set_value("Patient Claim Form", c.name, "central_push_error", str(e)[:2000])
		frappe.db.commit()
		time.sleep(5)

	if notify_user:
		frappe.publish_realtime(
			"org_sync_push_complete",
			{"title": "Slow Retry Complete", "message": f"{succeeded} of {total} succeeded this time."},
			user=notify_user,
		)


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


def _maybe_send_failure_alert(settings, status):
	"""Fires exactly once when the failure streak first reaches the
	threshold — not on every run after that — so a broken sync doesn't
	spam the inbox for as long as it stays broken. A later success (which
	breaks the streak) re-arms it for next time."""
	if not settings.alert_email or status == "Success":
		return
	threshold = cint(settings.failure_alert_threshold) or 3
	recent = frappe.get_all(
		"Org Sync Log", fields=["status"], order_by="run_at desc", limit_page_length=threshold
	)
	streak = 0
	for row in recent:
		if row.status == "Success":
			break
		streak += 1
	if streak != threshold:
		return
	frappe.sendmail(
		recipients=[settings.alert_email],
		subject="NWP: Central sync has failed for several runs in a row",
		message=(
			f"The push to central has now failed or partially failed {threshold} runs in a row.<br>"
			f"Latest run: {settings.last_run_status}<br><br>"
			"Check Central Sync Status or Org Sync Log for details."
		),
	)


def scheduled_push(manual=False, notify_user=None, scheduled=False):
	settings = frappe.get_single("Org Sync Settings")
	if not settings.enable_sync or is_fetch_mode(settings):
		return None
	if not manual and not scheduled:
		# Only Run Now (manual) and run_scheduled_push (scheduled) start a
		# push. A leftover call from the old every-15-minutes hooks.py job,
		# firing during a deploy before migrate removes it, does nothing.
		return None

	try:
		result = push_approved_records(settings, notify_user=notify_user)
	except Exception:
		error_summary = "FAILED — " + frappe.get_traceback()[:200]
		result = {
			"registrations_pushed": 0,
			"claims_pushed": 0,
			"budgets_pushed": 0,
			"disbursements_pushed": 0,
			"deletions_pushed": 0,
			"failed_count": 1,
			"summary": error_summary,
			"short_summary": error_summary,
		}

	settings.db_set("last_run_at", now_datetime())
	settings.db_set("last_run_status", result["short_summary"])
	if not manual:
		settings.db_set("last_scheduled_run_at", now_datetime())
	frappe.db.commit()

	status = _log_run(result)
	_maybe_send_failure_alert(settings, status)
	frappe.db.commit()

	if notify_user:
		frappe.publish_realtime(
			"org_sync_push_complete",
			{"title": "Push Complete", "message": result["short_summary"]},
			user=notify_user,
		)
	return result["summary"]
