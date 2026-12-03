import frappe
from frappe.model.document import Document
from frappe.utils import now_datetime

# Central aggregates every organization's claims into one table — these
# checks only make sense run there, never on an organization's own site
# (where Patient ID is just that site's own local numbering, not
# comparable across hospitals/organizations the way it is once everyone's
# data has landed in one place).
TOO_MANY_SUBSIDIES_THRESHOLD = 5


class ClaimQualityFlag(Document):
	pass


def _is_central_site():
	return bool(frappe.db.get_single_value("Org Sync Settings", "is_central_site"))


def _upsert_flag(check_type, organization, hospital, detail, claim_names, match_key, patient_id=None, invoice_number=None):
	"""Keeps re-running the checks from creating endless duplicate flags for
	the same underlying issue — matched by check_type + hospital + match_key,
	a stable key built per check (see each _detect_* function). An existing
	flag's status/resolution_note (a human's own review decision) is never
	touched here, only the descriptive fields that explain what was found."""
	existing = frappe.db.get_value(
		"Claim Quality Flag", {"check_type": check_type, "hospital": hospital, "match_key": match_key}
	)
	values = {
		"organization": organization,
		"hospital": hospital,
		"patient_id": patient_id,
		"invoice_number": invoice_number,
		"detail": detail,
		"claims_involved": claim_names,
		"flagged_at": now_datetime(),
	}
	if existing:
		frappe.db.set_value("Claim Quality Flag", existing, values)
	else:
		doc = frappe.new_doc("Claim Quality Flag")
		doc.update(values)
		doc.check_type = check_type
		doc.match_key = match_key
		doc.status = "Open"
		doc.insert(ignore_permissions=True)


def _detect_too_many_subsidies():
	"""Same Patient ID, same hospital, more than 5 Approved claims total —
	Patient ID is only ever a hospital's own local numbering, never a real
	cross-hospital identity, so this is deliberately scoped to one hospital
	at a time."""
	rows = frappe.db.sql(
		"""
		SELECT MAX(organization) AS organization, organization_copy AS hospital, patient_id,
		       COUNT(*) AS cnt, GROUP_CONCAT(name ORDER BY name SEPARATOR ', ') AS claim_names
		FROM `tabPatient Claim Form`
		WHERE approval_status = 'Approved'
		  AND patient_id IS NOT NULL AND patient_id != ''
		  AND organization_copy IS NOT NULL AND organization_copy != ''
		GROUP BY organization_copy, patient_id
		HAVING COUNT(*) > %s
		""",
		(TOO_MANY_SUBSIDIES_THRESHOLD,),
		as_dict=True,
	)
	for r in rows:
		_upsert_flag(
			"Too Many Subsidies",
			r.organization,
			r.hospital,
			f"{r.cnt} approved claims for this patient at this hospital",
			r.claim_names,
			match_key=r.patient_id,
			patient_id=r.patient_id,
		)


def _detect_duplicate_invoice_number():
	"""Same hospital reusing the same invoice number on more than one claim
	— "0" and blank are placeholders for "not entered yet" in real data, not
	genuine duplicates, so both are excluded."""
	rows = frappe.db.sql(
		"""
		SELECT MAX(organization) AS organization, organization_copy AS hospital, invoice_number,
		       COUNT(*) AS cnt, GROUP_CONCAT(name ORDER BY name SEPARATOR ', ') AS claim_names
		FROM `tabPatient Claim Form`
		WHERE invoice_number IS NOT NULL AND invoice_number != '' AND invoice_number != '0'
		  AND organization_copy IS NOT NULL AND organization_copy != ''
		GROUP BY organization_copy, invoice_number
		HAVING COUNT(*) > 1
		""",
		as_dict=True,
	)
	for r in rows:
		_upsert_flag(
			"Duplicate Invoice Number",
			r.organization,
			r.hospital,
			f"Invoice '{r.invoice_number}' used on {r.cnt} claims at this hospital",
			r.claim_names,
			match_key=r.invoice_number,
			invoice_number=r.invoice_number,
		)


def _detect_same_patient_same_visit():
	"""Same Patient ID, same hospital, same Date of Visit, more than one
	claim — but only when it is a real risk: NWP pays something on them, or
	two of them carry the exact same bill amount (a likely double entry).
	Hospitals routinely bill one visit in parts (consultation, medicines,
	lab) with no NWP share; those are normal and not flagged."""
	rows = frappe.db.sql(
		"""
		SELECT MAX(organization) AS organization, organization_copy AS hospital, patient_id, date_of_visit,
		       COUNT(*) AS cnt, GROUP_CONCAT(name ORDER BY name SEPARATOR ', ') AS claim_names,
		       SUM(IFNULL(apf_contribution, 0)) AS nwp,
		       COUNT(DISTINCT IFNULL(total_actual_final_bill_in_rs, 0)) AS distinct_amounts
		FROM `tabPatient Claim Form`
		WHERE patient_id IS NOT NULL AND patient_id != ''
		  AND organization_copy IS NOT NULL AND organization_copy != ''
		  AND date_of_visit IS NOT NULL
		GROUP BY organization_copy, patient_id, date_of_visit
		HAVING COUNT(*) > 1
		   AND (SUM(IFNULL(apf_contribution, 0)) > 0
		        OR COUNT(DISTINCT IFNULL(total_actual_final_bill_in_rs, 0)) < COUNT(*))
		""",
		as_dict=True,
	)
	seen = set()
	for r in rows:
		reasons = []
		if r.distinct_amounts < r.cnt:
			reasons.append("same bill amount repeated")
		if r.nwp:
			reasons.append(f"NWP share ₹{int(r.nwp):,}")
		match_key = f"{r.patient_id}__{r.date_of_visit}"
		seen.add((r.hospital, match_key))
		_upsert_flag(
			"Same Patient Same Visit",
			r.organization,
			r.hospital,
			f"{r.cnt} claims for the same patient's {r.date_of_visit} visit — " + ", ".join(reasons),
			r.claim_names,
			match_key=match_key,
			patient_id=r.patient_id,
		)
	_clear_stale_open_flags("Same Patient Same Visit", seen)


def _clear_stale_open_flags(check_type, seen):
	"""Removes flags still waiting for a decision whose problem no longer
	matches the check (data fixed, or the rule got stricter). Flags a person
	already decided on are kept as a record."""
	for f in frappe.get_all(
		"Claim Quality Flag", filters={"check_type": check_type, "status": "Open"}, fields=["name", "hospital", "match_key"]
	):
		if (f.hospital, f.match_key) not in seen:
			frappe.delete_doc("Claim Quality Flag", f.name, ignore_permissions=True, force=True)


def _detect_approved_missing_document():
	"""Marked Approved but missing its Prescription or Final Bill upload —
	one flag per claim, not grouped, since each is its own independent gap."""
	rows = frappe.get_all(
		"Patient Claim Form",
		filters={"approval_status": "Approved"},
		fields=["name", "organization", "organization_copy", "upload_prescription", "upload_final_bill"],
	)
	for r in rows:
		if not r.organization_copy:
			continue
		missing = []
		if not r.upload_prescription:
			missing.append("Prescription")
		if not r.upload_final_bill:
			missing.append("Final Bill")
		if missing:
			_upsert_flag(
				"Approved Missing Document",
				r.organization,
				r.organization_copy,
				"Approved but missing: " + ", ".join(missing),
				r.name,
				match_key=r.name,
			)


@frappe.whitelist()
def recompute_all():
	"""Manual "Recompute Now" entry point, plus the daily scheduled job —
	central-only; a no-op anywhere else so it's safe to leave this
	registered even on a site that isn't central."""
	if not _is_central_site():
		return None
	frappe.only_for("System Manager")
	_detect_too_many_subsidies()
	_detect_duplicate_invoice_number()
	_detect_same_patient_same_visit()
	_detect_approved_missing_document()
	frappe.db.commit()
	return "Recomputed."


def scheduled_recompute():
	if not _is_central_site():
		return
	_detect_too_many_subsidies()
	_detect_duplicate_invoice_number()
	_detect_same_patient_same_visit()
	_detect_approved_missing_document()
	frappe.db.commit()


@frappe.whitelist()
def get_summary(organization=None):
	"""The Data Quality page's KPI cards — one row per organization+check_type
	with how many are still Open vs. already reviewed, so a resolved/ignored
	flag doesn't keep demanding attention. Optionally scoped to one
	organization, matching whatever the page's own filter is set to."""
	frappe.only_for("System Manager")
	if not _is_central_site():
		return []
	condition = ""
	values = ()
	if organization:
		condition = "WHERE organization = %s"
		values = (organization,)
	rows = frappe.db.sql(
		f"""
		SELECT organization, check_type,
		       SUM(CASE WHEN status = 'Open' THEN 1 ELSE 0 END) AS open_count,
		       COUNT(*) AS total_count
		FROM `tabClaim Quality Flag`
		{condition}
		GROUP BY organization, check_type
		ORDER BY organization, check_type
		""",
		values,
		as_dict=True,
	)
	return rows


@frappe.whitelist()
def get_flags(organization=None, check_type=None, status=None):
	frappe.only_for("System Manager")
	if not _is_central_site():
		return []
	filters = {}
	if organization:
		filters["organization"] = organization
	if check_type:
		filters["check_type"] = check_type
	if status:
		filters["status"] = status
	return frappe.get_all(
		"Claim Quality Flag",
		filters=filters,
		fields=[
			"name", "check_type", "organization", "hospital", "patient_id",
			"invoice_number", "detail", "claims_involved", "flagged_at", "status", "resolution_note",
		],
		order_by="flagged_at desc",
	)


@frappe.whitelist()
def set_flag_status(name, status, resolution_note=None):
	frappe.only_for("System Manager")
	if not _is_central_site():
		return None
	if status not in ("Open", "Resolved", "Ignored"):
		frappe.throw("Invalid status.")
	if not frappe.db.exists("Claim Quality Flag", name):
		frappe.throw("No such flag.")
	values = {"status": status}
	if resolution_note is not None:
		values["resolution_note"] = resolution_note
	frappe.db.set_value("Claim Quality Flag", name, values)
	frappe.db.commit()
	return "ok"


@frappe.whitelist()
def get_organizations():
	"""Distinct organizations that have at least one flag — for the page's
	Organization filter dropdown."""
	frappe.only_for("System Manager")
	if not _is_central_site():
		return []
	return frappe.get_all(
		"Claim Quality Flag", distinct=True, filters={"organization": ["is", "set"]}, pluck="organization", order_by="organization asc"
	)
