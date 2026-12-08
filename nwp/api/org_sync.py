import base64
import re
from difflib import SequenceMatcher

import frappe

DUPLICATE_SIMILARITY_THRESHOLD = 0.84

ALLOWED_DOCTYPES = {
	"Patient Registration",
	"Patient Claim Form",
	"Network Hospital Budget",
	"Budget Disbursement",
}


def _source_org():
	"""Organization identity comes from WHO is authenticated (the API
	user tied to their key+secret), never from anything in the request
	body — so one organization can never claim to be another just by
	putting a different name in the payload."""
	org = frappe.db.get_value("Sync Partner Organization", {"api_user": frappe.session.user})
	if not org:
		frappe.throw("This API user is not registered as a Sync Partner Organization.")
	if frappe.db.get_value("Sync Partner Organization", org, "sync_mode") == "Fetch":
		# Central collects this organization's data itself, so a push
		# from their site is refused — the same records never arrive
		# both ways.
		frappe.throw(
			frappe._(
				"Central now collects this organization's data. On your site, set 'How Data "
				"Reaches Central' in Org Sync Settings to 'Central Fetches From This Site'."
			)
		)
	return org


def _normalize_master_name(value):
	# Loose comparison form (lowercase, punctuation/spacing collapsed) used to catch near-duplicate names.
	value = value.lower().strip()
	value = re.sub(r"[^a-z0-9]+", " ", value)
	return re.sub(r"\s+", " ", value).strip()


def _find_possible_duplicate(doctype, value):
	"""Compares `value` (not yet created) against every existing record of
	`doctype` and returns the closest match if it's close enough to likely
	be the same real-world entity under a different spelling — e.g. a typo
	on the organization's own site. Must run BEFORE the new record is
	created, so it's never compared against itself."""
	normalized_new = _normalize_master_name(value)
	if not normalized_new:
		return None, 0.0

	best_match, best_ratio = None, 0.0
	for existing in frappe.get_all(doctype, pluck="name"):
		if existing == value:
			continue
		normalized_existing = _normalize_master_name(existing)
		ratio = (
			1.0
			if normalized_existing == normalized_new
			else SequenceMatcher(None, normalized_new, normalized_existing).ratio()
		)
		if ratio > best_ratio:
			best_match, best_ratio = existing, ratio

	if best_match and best_ratio >= DUPLICATE_SIMILARITY_THRESHOLD:
		return best_match, best_ratio
	return None, 0.0


def _flag_possible_duplicate(doctype, value, matched_existing, ratio, source_org):
	"""Best-effort only, called AFTER the new master record has actually
	been created (its Dynamic Link fields need it to exist) — never blocks,
	alters, or rejects the sync itself; a failure here is logged and
	swallowed, same as the status-report side channel."""
	try:
		frappe.get_doc(
			{
				"doctype": "Master Data Duplicate Flag",
				"reference_doctype": doctype,
				"new_name": value,
				"matched_existing": matched_existing,
				"organization": source_org,
				"similarity": round(ratio * 100, 1),
				"flagged_at": frappe.utils.now_datetime(),
				"status": "Open",
			}
		).insert(ignore_permissions=True)
	except Exception:
		frappe.log_error(title="Master Data Duplicate Flag failed")


def _get_or_create_link(doctype, value, filters=None, source_org=None):
	"""Central aggregates from many different organizations, each of which
	can introduce a state/district/hospital name central has never seen
	before — so a missing Link target here isn't an error, it just means
	this is the first time this particular value has arrived. Creates it
	as a bare master record (named exactly as pushed) rather than
	rejecting the whole record."""
	if not value:
		return value
	existing = frappe.db.get_value(doctype, {"name": value, **(filters or {})})
	if existing:
		return existing

	if filters and frappe.db.exists(doctype, value):
		# A record with this exact name already exists — it just doesn't
		# match on one of the extra fields filters describes (e.g. this
		# hospital was auto-created before its Organization was ever known,
		# so it exists but with that field blank). That's not a new value
		# arriving, it's an old record missing a field — patch the blank
		# field(s) in rather than trying to insert a second record under
		# the same name, which Frappe would simply reject outright.
		for fieldname, val in filters.items():
			if val and not frappe.db.get_value(doctype, value, fieldname):
				frappe.db.set_value(doctype, value, fieldname, val)
		return value

	# Checked against the existing records *before* the new one is created
	# below, so the new record is never compared against itself.
	matched_existing, ratio = _find_possible_duplicate(doctype, value)

	doc = frappe.new_doc(doctype)
	doc.name = value
	if filters:
		doc.update(filters)
	doc.insert(ignore_permissions=True)
	if doc.name != value:
		# A doctype with no explicit "autoname" rule (e.g. Hospital With
		# Organization) silently ignores a pre-set name and generates a
		# random hash instead — force it to the intended name afterward.
		frappe.rename_doc(doctype, doc.name, value, force=True)

	if matched_existing:
		_flag_possible_duplicate(doctype, value, matched_existing, ratio, source_org)

	return value


def _resolve_registration_links(data, source_org=None):
	"""Patient Registration links to State List / District List / Hospital
	With Organization — all three can be brand new to central the first
	time any given organization's data arrives."""
	if data.get("state"):
		data["state"] = _get_or_create_link("State List", data["state"], source_org=source_org)
	if data.get("district"):
		data["district"] = _get_or_create_link(
			"District List",
			data["district"],
			{"state": data.get("state")} if data.get("state") else None,
			source_org=source_org,
		)
	if data.get("organization"):
		# Not a Link field on Patient Registration itself (plain Data,
		# fetched from the hospital) — resolved here anyway, purely so the
		# Organization Name master exists before Hospital With
		# Organization's own "organization" Link field is set from it, just
		# below (must run first, or that Link field fails validation
		# against a value that doesn't exist yet).
		_get_or_create_link("Organization Name", data["organization"], source_org=source_org)
	if data.get("hospital_name"):
		# Hospital With Organization has its own "organization" field — if a
		# brand new hospital gets auto-created here without it, this
		# registration's own Patient Registration.organization fallback
		# (which fetches FROM this exact hospital record) finds it blank
		# too and silently inherits the blank, permanently, since nothing
		# re-triggers that fetch on its own. Confirmed this is why many
		# Chinchpada registrations/claims arrived on central with Organization
		# blank: their hospital was auto-created here before this fix.
		data["hospital_name"] = _get_or_create_link(
			"Hospital With Organization",
			data["hospital_name"],
			{"organization": data.get("organization")} if data.get("organization") else None,
			source_org=source_org,
		)


def _resolve_claim_links(data, source_org=None):
	"""Patient Claim Form links to Type of service / Doctor / Approve
	Status / Organization / Other Donor Name — all five can be brand new
	to central. Organization and Other Donor Name were missing from this
	list entirely, which is the real cause behind a whole class of
	claims failing: most claims succeed by updating a central record
	that already exists from an earlier sync (which skips link
	validation), but any genuinely new claim whose Organization or Other
	Donor Name central has never seen goes through full validation on
	insert and was rejected outright, every time, since nothing ever
	created that missing master record."""
	if data.get("type_of_service"):
		data["type_of_service"] = _get_or_create_link(
			"Type of service", data["type_of_service"], source_org=source_org
		)
	if data.get("treating_doctor_name"):
		data["treating_doctor_name"] = _get_or_create_link(
			"Doctor", data["treating_doctor_name"], source_org=source_org
		)
	if data.get("approval_status"):
		data["approval_status"] = _get_or_create_link(
			"Approve Status", data["approval_status"], source_org=source_org
		)
	if data.get("organization"):
		data["organization"] = _get_or_create_link(
			"Organization Name", data["organization"], source_org=source_org
		)
	if data.get("organization_copy"):
		# Despite its name, this field holds the HOSPITAL, not the
		# organization (fetched from the claim's own registration's
		# hospital_name) — must run after Organization above is resolved,
		# same reasoning as _resolve_registration_links/_resolve_budget_links.
		data["organization_copy"] = _get_or_create_link(
			"Hospital With Organization",
			data["organization_copy"],
			{"organization": data.get("organization")} if data.get("organization") else None,
			source_org=source_org,
		)
	if data.get("other_donor_name"):
		data["other_donor_name"] = _get_or_create_link(
			"Other Donor Name", data["other_donor_name"], source_org=source_org
		)
	for row in data.get("service_and_rate") or []:
		# Each row's own "service" is itself a Link (to Service List and
		# Rates) — same as every other link on this claim, can be brand new
		# to central the first time this organization's data arrives.
		if row.get("service"):
			row["service"] = _get_or_create_link(
				"Service List and Rates", row["service"], source_org=source_org
			)


def _resolve_budget_links(data, source_org=None):
	"""Network Hospital Budget links to Hospital With Organization /
	Organization Name / Financial Year — all three can be brand new to
	central the first time any given organization's budget data arrives."""
	if data.get("organization_name"):
		data["organization_name"] = _get_or_create_link(
			"Organization Name", data["organization_name"], source_org=source_org
		)
	if data.get("hospital_name"):
		# Must run after Organization Name is resolved above — Hospital
		# With Organization's own "organization" Link field is set from it
		# here, which fails validation if that record doesn't exist yet.
		data["hospital_name"] = _get_or_create_link(
			"Hospital With Organization",
			data["hospital_name"],
			{"organization": data.get("organization_name")} if data.get("organization_name") else None,
			source_org=source_org,
		)
	if data.get("financial_year"):
		data["financial_year"] = _get_or_create_link(
			"Financial Year", data["financial_year"], source_org=source_org
		)


def _resolve_disbursement_links(data, source_org=None):
	"""Budget Disbursement links to Hospital With Organization /
	Organization Name — same reasoning as _resolve_budget_links."""
	if data.get("organization"):
		data["organization"] = _get_or_create_link(
			"Organization Name", data["organization"], source_org=source_org
		)
	if data.get("hospital_name"):
		# Must run after Organization Name is resolved above — see
		# _resolve_budget_links for why the order matters here.
		data["hospital_name"] = _get_or_create_link(
			"Hospital With Organization",
			data["hospital_name"],
			{"organization": data.get("organization")} if data.get("organization") else None,
			source_org=source_org,
		)


def _attach_file(doctype, docname, fieldname, file_payload):
	# Saves a claim's uploaded file (sent across as base64) as a real File record on central.
	if not file_payload:
		return None
	content = base64.b64decode(file_payload["content_base64"])
	file_doc = frappe.get_doc(
		{
			"doctype": "File",
			"file_name": file_payload["file_name"],
			"attached_to_doctype": doctype,
			"attached_to_name": docname,
			"attached_to_field": fieldname,
			"content": content,
			"is_private": 1,
		}
	)
	file_doc.insert(ignore_permissions=True)
	return file_doc.file_url


def _upsert(doctype, source_org, source_name, data, natural_key_filters=None):
	# Updates the matching record if one already exists (by source, or by natural key for a hand-imported one); otherwise creates it new.
	existing = frappe.db.get_value(doctype, {"source_org": source_org, "source_name": source_name})

	if not existing and natural_key_filters:
		# Covers data that reached central some other way before this
		# organization ever synced it — e.g. a hand-imported Excel
		# baseline of existing patients. Only ever matches a record with
		# no source_org of its own (never synced via the API by anyone),
		# so this can never reassign or overwrite another organization's
		# already-synced record just because of a coincidentally shared
		# Patient ID.
		existing = frappe.db.get_value(doctype, natural_key_filters)

	if existing:
		data = dict(data, source_org=source_org, source_name=source_name)
		# A child table field (e.g. Patient Claim Form's own Service List
		# and Percentage rows) arrives as a plain list — frappe.db.set_value
		# can only write scalar columns on the parent row itself, so a list
		# value there is silently wrong, not just slow. Routed through a
		# real Document instead, same as a brand new record already is.
		table_fields = {k: v for k, v in data.items() if isinstance(v, list)}
		scalar_fields = {k: v for k, v in data.items() if k not in table_fields}
		frappe.db.set_value(doctype, existing, scalar_fields)
		if table_fields:
			doc = frappe.get_doc(doctype, existing)
			for fieldname, rows in table_fields.items():
				doc.set(fieldname, rows)
			doc.save(ignore_permissions=True)
		return existing

	doc = frappe.new_doc(doctype)
	doc.update(data)
	doc.source_org = source_org
	doc.source_name = source_name
	doc.insert(ignore_permissions=True)
	return doc.name


@frappe.whitelist(methods=["POST"])
def receive_record(
	doctype: str,
	source_name: str,
	data: str | dict,
	files: str | dict | None = None,
	source_prid: str | None = None,
) -> dict:
	# The main endpoint every organization's scheduled push calls — resolves links, finds/creates the record, attaches its files.
	if doctype not in ALLOWED_DOCTYPES:
		return {"ok": False, "error": f"'{doctype}' is not synced to central."}
	return save_record(_source_org(), doctype, source_name, data, files, source_prid)


def save_record(source_org, doctype, source_name, data, files=None, source_prid=None):
	"""Saves one record on central for source_org. Shared by both ways data
	arrives: a partner pushing it (receive_record) and central fetching it
	from the partner (sync_partner_organization.fetch_partner) — so both
	save it exactly the same way."""
	if doctype not in ALLOWED_DOCTYPES:
		return {"ok": False, "error": f"'{doctype}' is not synced to central."}
	data = frappe.parse_json(data) if isinstance(data, str) else dict(data or {})
	files = frappe.parse_json(files) if isinstance(files, str) else (files or {})

	if doctype == "Patient Registration":
		_resolve_registration_links(data, source_org)

	if doctype == "Network Hospital Budget":
		_resolve_budget_links(data, source_org)

	if doctype == "Budget Disbursement":
		_resolve_disbursement_links(data, source_org)

	if doctype == "Patient Claim Form":
		_resolve_claim_links(data, source_org)
		if source_prid:
			central_prid = frappe.db.get_value(
				"Patient Registration", {"source_org": source_org, "source_name": source_prid}
			)
			if not central_prid:
				return {
					"ok": False,
					"error": f"Registration '{source_prid}' for this claim hasn't synced to central yet.",
				}
			data["prid"] = central_prid

	natural_key_filters = None
	if doctype == "Patient Registration" and data.get("patient_id") and data.get("organization"):
		# Patient ID alone is NOT safe as a natural key across
		# organizations: it's often just each site's own auto-numbered
		# PRID (PID-0001, PID-0002, ...) typed in as a stand-in MRN, and
		# every organization's site runs that counter independently from
		# zero — two unrelated patients at two different organizations can
		# easily land on the exact same "PID-0001". Requiring Organization
		# to match too means a real collision would need the same ID AND
		# the same organization, which validate_duplicate_patient_id()
		# already guards against on each org's own site.
		natural_key_filters = {
			"patient_id": data["patient_id"],
			"organization": data["organization"],
			"source_org": ["is", "not set"],
		}
	elif (
		doctype == "Patient Claim Form"
		and data.get("patient_id")
		and data.get("organization")
		and data.get("invoice_number")
	):
		# Patient ID alone can't tell "the same claim synced twice" apart
		# from "a new visit" — one patient can have several genuinely
		# separate claims (e.g. a hand-imported baseline claim sitting on
		# central with no source_org, which this organization's own copy
		# of that same claim would otherwise duplicate once sync starts).
		# Invoice Number identifies one specific billing event, so
		# Organization + Patient ID + Invoice Number together pin down
		# one real claim, not just one patient.
		natural_key_filters = {
			"patient_id": data["patient_id"],
			"organization": data["organization"],
			"invoice_number": data["invoice_number"],
			"source_org": ["is", "not set"],
		}
	elif (
		doctype == "Network Hospital Budget"
		and data.get("organization_name")
		and data.get("hospital_name")
		and data.get("financial_year")
	):
		# A hospital can get more than one grant/top-up within the same
		# financial year, so Hospital + Financial Year alone isn't enough
		# to pin down one specific budget — Grant ID distinguishes those
		# (blank on both sides is still a valid, equal match for a budget
		# that was never given one).
		natural_key_filters = {
			"organization_name": data["organization_name"],
			"hospital_name": data["hospital_name"],
			"financial_year": data["financial_year"],
			"grant_id": data.get("grant_id") or "",
			"source_org": ["is", "not set"],
		}
	elif (
		doctype == "Budget Disbursement"
		and data.get("organization")
		and data.get("hospital_name")
		and data.get("date")
	):
		# Weaker than the other natural keys — nothing on this doctype
		# (no voucher/installment number, no link back to its budget)
		# uniquely identifies one disbursement. Organization + Hospital +
		# Date + Amount is the best available match; two genuinely
		# different disbursements to the same hospital on the same day
		# for the same amount would incorrectly collide, but that's a far
		# narrower risk than never matching at all and always duplicating.
		natural_key_filters = {
			"organization": data["organization"],
			"hospital_name": data["hospital_name"],
			"date": data["date"],
			"disbursed_amount": data.get("disbursed_amount"),
			"source_org": ["is", "not set"],
		}

	name = _upsert(doctype, source_org, source_name, data, natural_key_filters)

	for fieldname, file_payload in files.items():
		file_url = _attach_file(doctype, name, fieldname, file_payload)
		if file_url:
			frappe.db.set_value(doctype, name, fieldname, file_url)

	frappe.db.commit()
	return {"ok": True, "name": name}


# doctype -> (main amount field, bill field) saved on Central Sync Deletion
# Log when central deletes its copy. Registrations carry no amount.
DELETED_AMOUNT_FIELDS = {
	"Patient Claim Form": ("apf_contribution", "total_actual_final_bill_in_rs"),
	"Network Hospital Budget": ("total_budget", None),
	"Budget Disbursement": ("disbursed_amount", None),
}


@frappe.whitelist(methods=["POST"])
def delete_record(doctype: str, source_name: str, deleted_by: str | None = None):
	"""The other half of keeping central in sync with deletions — a record
	removed on the organization's own site after it already reached central
	would otherwise leave a stale copy here forever, since this sync only
	ever pushed new/changed data and had no way to express "this is gone
	now". Matched the same way every update is: by (source_org,
	source_name), never by central's own name for it. Finding nothing to
	delete is not an error — it just means central never had a copy, or
	already removed it on an earlier attempt; either way the organization's
	own record is gone, which is the actual goal."""
	if doctype not in ALLOWED_DOCTYPES:
		return {"ok": False, "error": f"'{doctype}' is not synced to central."}
	return remove_record(_source_org(), doctype, source_name, deleted_by)


def remove_record(source_org, doctype, source_name, deleted_by=None):
	"""Removes central's copy of one record for source_org. Shared by the
	push (delete_record) and the fetch, same as save_record."""
	if doctype not in ALLOWED_DOCTYPES:
		return {"ok": False, "error": f"'{doctype}' is not synced to central."}
	name = frappe.db.get_value(doctype, {"source_org": source_org, "source_name": source_name})
	if name:
		# Keep the money side of what is removed, read from central's own
		# copy just before deleting it — so "before / after deleting" totals
		# stay possible on Central Sync Status once the record is gone.
		amount_field, bill_field = DELETED_AMOUNT_FIELDS.get(doctype, (None, None))
		amounts = (
			frappe.db.get_value(doctype, name, [f for f in (amount_field, bill_field) if f], as_dict=True)
			or {}
		)
		frappe.delete_doc(doctype, name, force=True, ignore_permissions=True)
		# Central had no visibility at all into deletions before this —
		# logged purely so a central user can SEE what was removed and by
		# which organization, never read back by the delete flow itself.
		frappe.get_doc(
			{
				"doctype": "Central Sync Deletion Log",
				"reference_doctype": doctype,
				"organization": source_org,
				"record_name": source_name,
				"deleted_at": frappe.utils.now_datetime(),
				# Who deleted it on the organization's own site — optional, so
				# an organization still on older code (which doesn't send it)
				# keeps working; Frappe drops unknown arguments the other way.
				"deleted_by": (deleted_by or "")[:140],
				"deleted_amount": amounts.get(amount_field) if amount_field else None,
				"deleted_bill_amount": amounts.get(bill_field) if bill_field else None,
				"amounts_recorded": 1,
			}
		).insert(ignore_permissions=True)

	frappe.db.commit()
	return {"ok": True, "deleted": bool(name)}


@frappe.whitelist(methods=["POST"])
def report_sync_status(summaries: str | list, details: str | list | None = None) -> dict:
	"""Central only ever sees what's actually ARRIVED — it has no way to
	know how much an organization's own site holds in total, or why
	anything still sitting there hasn't come across yet. This is the other
	half: each organization's own site calls this after every sync run with
	its own counts and the reasons behind anything pending/failed, so
	central can show it without ever touching that site directly. A
	snapshot, not live — only as fresh as the organization's last run."""
	return save_status_report(_source_org(), summaries, details)


def save_status_report(source_org, summaries, details=None):
	"""Stores one partner's own counts and pending/failed reasons. Shared by
	the push (report_sync_status) and the fetch, same as save_record."""
	summaries = frappe.parse_json(summaries) if isinstance(summaries, str) else (summaries or [])
	details = frappe.parse_json(details) if isinstance(details, str) else (details or [])

	now = frappe.utils.now_datetime()
	for s in summaries:
		doctype = s.get("reference_doctype")
		if doctype not in ALLOWED_DOCTYPES:
			continue
		name = f"{source_org}-{doctype}"
		values = {
			"total": s.get("total", 0),
			"sent": s.get("sent", 0),
			"pending": s.get("pending", 0),
			"failed": s.get("failed", 0),
			"reported_at": now,
		}
		if frappe.db.exists("Org Sync Status Summary", name):
			frappe.db.set_value("Org Sync Status Summary", name, values)
		else:
			doc = frappe.new_doc("Org Sync Status Summary")
			doc.name = name
			doc.organization = source_org
			doc.reference_doctype = doctype
			doc.update(values)
			doc.insert(ignore_permissions=True)

	# Individual pending/failed records are replaced wholesale on every
	# report, per doctype actually reported this time — never accumulated,
	# since a record that's since gone Sent (or been deleted) must not
	# keep showing up here just because an old row was never cleared.
	reported_doctypes = {s.get("reference_doctype") for s in summaries if s.get("reference_doctype")}
	for doctype in reported_doctypes:
		frappe.db.delete("Org Sync Status Detail", {"organization": source_org, "reference_doctype": doctype})

	for d in details:
		doctype = d.get("reference_doctype")
		if doctype not in ALLOWED_DOCTYPES:
			continue
		frappe.get_doc(
			{
				"doctype": "Org Sync Status Detail",
				"organization": source_org,
				"reference_doctype": doctype,
				"record_name": d.get("record_name"),
				"status": d.get("status"),
				"reason": (d.get("reason") or "")[:500],
				"reported_at": now,
			}
		).insert(ignore_permissions=True)

	frappe.db.commit()
	return {"ok": True}
