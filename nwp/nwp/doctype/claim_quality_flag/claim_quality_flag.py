import frappe
from frappe.model.document import Document
from frappe.utils import cint, flt, now_datetime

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


def _upsert_flag(
	check_type, organization, hospital, detail, claim_names, match_key, patient_id=None, invoice_number=None
):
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
	seen = set()
	for r in rows:
		seen.add((r.hospital, r.patient_id))
		_upsert_flag(
			"Too Many Subsidies",
			r.organization,
			r.hospital,
			f"{r.cnt} approved claims for this patient at this hospital",
			r.claim_names,
			match_key=r.patient_id,
			patient_id=r.patient_id,
		)
	_clear_stale_flags("Too Many Subsidies", seen)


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
	seen = set()
	for r in rows:
		seen.add((r.hospital, r.invoice_number))
		_upsert_flag(
			"Duplicate Invoice Number",
			r.organization,
			r.hospital,
			f"Invoice '{r.invoice_number}' used on {r.cnt} claims at this hospital",
			r.claim_names,
			match_key=r.invoice_number,
			invoice_number=r.invoice_number,
		)
	_clear_stale_flags("Duplicate Invoice Number", seen)


def _clear_stale_flags(check_type, seen):
	"""A flag whose problem is no longer found (data fixed, or the rule got
	stricter): still waiting for a decision -> removed; sent back to the
	hospital -> marked fixed, since the hospital corrected it. Every other
	decision a person made is kept as a record."""
	for f in frappe.get_all(
		"Claim Quality Flag",
		filters={"check_type": check_type, "status": ["in", ["Open", "Ask Hospital"]]},
		fields=["name", "hospital", "match_key", "status"],
	):
		if (f.hospital, f.match_key) in seen:
			continue
		if f.status == "Open":
			frappe.delete_doc("Claim Quality Flag", f.name, ignore_permissions=True, force=True)
		else:
			frappe.db.set_value(
				"Claim Quality Flag",
				f.name,
				{
					"status": "Resolved",
					"resolution_note": "Fixed by the hospital — the problem is no longer found.",
				},
			)


# Claim details every claim should carry (patient name is not checked).
# Date of discharge only applies to an In Patient stay.
CLAIM_DETAIL_FIELDS = (
	("type_of_service", "Type of Service"),
	("date_of_visit", "Date of visit / admission"),
	("date_of_discharge", "Date of discharge"),
	("final_diagnosis", "Final diagnosis"),
	("why_this_patient_is_eligible_for_subsidy_for_this_service", "Why this patient is eligible"),
	("package_and_service", "Package and service"),
)
DISCHARGE_ONLY_FOR = "In Patient Service"


def _detect_missing_claim_details():
	"""A claim with any of the details above left empty — one flag per
	claim, naming exactly what is missing, so the hospital knows what to
	fill in."""
	fields = [f for f, _label in CLAIM_DETAIL_FIELDS]
	rows = frappe.get_all(
		"Patient Claim Form",
		filters={"organization_copy": ["is", "set"]},
		fields=["name", "organization", "organization_copy", "patient_id", *fields],
	)
	seen = set()
	for r in rows:
		missing = [
			label
			for field, label in CLAIM_DETAIL_FIELDS
			if not str(r.get(field) or "").strip()
			and not (field == "date_of_discharge" and r.type_of_service != DISCHARGE_ONLY_FOR)
		]
		if not missing:
			continue
		seen.add((r.organization_copy, r.name))
		_upsert_flag(
			"Missing Claim Details",
			r.organization,
			r.organization_copy,
			"Missing: " + ", ".join(missing),
			r.name,
			match_key=r.name,
			patient_id=r.patient_id,
		)
	_clear_stale_flags("Missing Claim Details", seen)


# Checks no longer run (a same-day repeat visit is normal; the invoice bill
# is checked by people). Their flags still waiting for a decision are
# cleared; decisions people already made stay as a record.
RETIRED_CHECKS = ("Same Patient Same Visit", "Approved Missing Document")


def _retire_checks():
	for f in frappe.get_all(
		"Claim Quality Flag",
		filters={"check_type": ["in", RETIRED_CHECKS], "status": ["in", ["Open", "Ask Hospital"]]},
		fields=["name", "status"],
	):
		if f.status == "Open":
			frappe.delete_doc("Claim Quality Flag", f.name, ignore_permissions=True, force=True)
		else:
			frappe.db.set_value(
				"Claim Quality Flag",
				f.name,
				{"status": "Resolved", "resolution_note": "This check is no longer run."},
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
	_detect_missing_claim_details()
	_retire_checks()
	frappe.db.commit()
	return "Recomputed."


def scheduled_recompute():
	if not _is_central_site():
		return
	_detect_too_many_subsidies()
	_detect_duplicate_invoice_number()
	_detect_missing_claim_details()
	_retire_checks()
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
def get_flags(organization: str | None = None, check_type: str | None = None, status: str | None = None):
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
			"name",
			"check_type",
			"organization",
			"hospital",
			"patient_id",
			"invoice_number",
			"detail",
			"claims_involved",
			"flagged_at",
			"status",
			"resolution_note",
		],
		order_by="flagged_at desc",
	)


DECISIONS = ("Open", "Resolved", "Ignored", "Ask Hospital", "Suspected Fraud")


def _save_decision(names, status, note=None):
	if status not in DECISIONS:
		frappe.throw("Invalid status.")
	reviewed = (
		{"reviewed_by": None, "reviewed_on": None}
		if status == "Open"
		else {"reviewed_by": frappe.session.user, "reviewed_on": now_datetime()}
	)
	for name in names:
		if not frappe.db.exists("Claim Quality Flag", name):
			frappe.throw(f"No such flag: {name}")
		values = {"status": status, **reviewed}
		if note is not None:
			values["resolution_note"] = note
		frappe.db.set_value("Claim Quality Flag", name, values)
	frappe.db.commit()


@frappe.whitelist()
def set_flag_status(name, status, resolution_note=None):
	frappe.only_for("System Manager")
	if not _is_central_site():
		return None
	_save_decision([name], status, resolution_note)
	return "ok"


@frappe.whitelist()
def set_flags_status(names, status, resolution_note=None):
	"""One decision (and one note) for many flags at once."""
	frappe.only_for("System Manager")
	if not _is_central_site():
		return None
	names = frappe.parse_json(names) if isinstance(names, str) else names
	if not names or len(names) > 5000:
		frappe.throw("Pick between 1 and 5,000 items.")
	_save_decision(names, status, resolution_note)
	return len(names)


def _claim_names(flag):
	return [c.strip() for c in (flag.claims_involved or "").split(",") if c.strip()]


@frappe.whitelist()
def get_review(organization: str | None = None):
	"""Everything the data quality review screen needs in one call: every
	flag with its claims, the NWP contribution on them and the other
	problems found on the same claims."""
	frappe.only_for("System Manager")
	if not _is_central_site():
		return {}
	filters = {"organization": organization} if organization else {}
	flags = frappe.get_all(
		"Claim Quality Flag",
		filters=filters,
		fields=[
			"name",
			"check_type",
			"organization",
			"hospital",
			"patient_id",
			"invoice_number",
			"detail",
			"claims_involved",
			"status",
			"resolution_note",
			"reviewed_by",
			"reviewed_on",
		],
		order_by="hospital asc, name asc",
	)
	all_claims = sorted({c for f in flags for c in _claim_names(f)})
	nwp = {}
	for i in range(0, len(all_claims), 1000):
		chunk = all_claims[i : i + 1000]
		for row in frappe.get_all(
			"Patient Claim Form", filters={"name": ["in", chunk]}, fields=["name", "apf_contribution"]
		):
			nwp[row.name] = row.apf_contribution or 0
	# Which problems each claim has (open flags only).
	problems = {}
	for f in flags:
		if f.status == "Open":
			for c in _claim_names(f):
				problems.setdefault(c, set()).add(f.check_type)
	names = {}
	items = []
	for f in flags:
		claims = _claim_names(f)
		money = sum(nwp.get(c, 0) for c in claims)
		if f.reviewed_by and f.reviewed_by not in names:
			names[f.reviewed_by] = frappe.utils.get_fullname(f.reviewed_by)
		items.append(
			{
				**f,
				"claims": claims,
				"nwp": money,
				"other_problems": sorted({p for c in claims for p in problems.get(c, ())} - {f.check_type}),
				"reviewed_by_name": names.get(f.reviewed_by) if f.reviewed_by else None,
			}
		)
	return {"items": items}


@frappe.whitelist()
def get_case(name: str):
	"""One flag with the facts of each of its claims, for the one-at-a-time
	review card."""
	frappe.only_for("System Manager")
	if not _is_central_site():
		return {}
	flag = frappe.get_doc("Claim Quality Flag", name)
	claims = []
	for c in _claim_names(flag)[:12]:
		row = frappe.db.get_value(
			"Patient Claim Form",
			c,
			[
				"name",
				"patient_id",
				"name1",
				"age",
				"gender",
				"date_of_visit",
				"type_of_service",
				"final_diagnosis",
				"total_actual_final_bill_in_rs",
				"apf_contribution",
				"approval_status",
				"invoice_number",
				"invoice_date",
				"upload_prescription",
				"upload_final_bill",
			],
			as_dict=True,
		)
		if row:
			claims.append(row)
	return {"flag": flag.as_dict(), "claims": claims, "total_claims": len(_claim_names(flag))}


@frappe.whitelist()
def get_organizations():
	"""Distinct organizations that have at least one flag — for the page's
	Organization filter dropdown."""
	frappe.only_for("System Manager")
	if not _is_central_site():
		return []
	return frappe.get_all(
		"Claim Quality Flag",
		distinct=True,
		filters={"organization": ["is", "set"]},
		pluck="organization",
		order_by="organization asc",
	)


# How the patient list can be ordered: a fixed list, never a column name
# taken from the request.
PATIENT_SORTS = {
	"claims": "claims DESC, nwp DESC, bill DESC",
	"nwp": "nwp DESC, claims DESC",
	"bill": "bill DESC, claims DESC",
}
MAX_PATIENT_ROWS = 500


@frappe.whitelist(methods=["GET"])
def get_patients(
	organization: str | None = None,
	hospital: str | None = None,
	from_date: str | None = None,
	to_date: str | None = None,
	sort: str = "claims",
	source_org: str | None = None,
	search: str | None = None,
	start: int = 0,
	page_length: int = MAX_PATIENT_ROWS,
	with_amount: int = 0,
) -> dict:
	"""One row per patient (Patient ID at one hospital — the ID is each
	hospital's own numbering, so the same ID at two hospitals is two
	people): how many claims, how much was billed and how much NWP pays.
	Ordered by most claims, highest NWP share or highest bill, so whoever
	reviews sees the patients worth a closer look first. Visit dates
	filter which claims are counted."""
	frappe.has_permission("Patient Claim Form", "read", throw=True)
	if not _is_central_site():
		return {}
	order_by = PATIENT_SORTS.get(sort)
	if not order_by:
		frappe.throw(frappe._("Unknown sort."))

	conditions = ["IFNULL(patient_id, '') != ''", "IFNULL(organization_copy, '') != ''"]
	# One page at a time; "start" walks through every patient.
	values = {
		"start": max(cint(start), 0),
		"limit": min(max(cint(page_length), 1), MAX_PATIENT_ROWS),
		"too_many": TOO_MANY_SUBSIDIES_THRESHOLD,
	}
	if organization:
		conditions.append("organization = %(organization)s")
		values["organization"] = organization
	if source_org:  # the partner the claims were collected from
		conditions.append("source_org = %(source_org)s")
		values["source_org"] = source_org
	if search and search.strip():  # part of the patient's name or ID
		conditions.append("(patient_id LIKE %(search)s OR name1 LIKE %(search)s)")
		term = search.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
		values["search"] = f"%{term}%"
	if hospital:
		conditions.append("organization_copy = %(hospital)s")
		values["hospital"] = hospital
	if from_date:
		conditions.append("date_of_visit >= %(from_date)s")
		values["from_date"] = frappe.utils.getdate(from_date)
	if to_date:
		conditions.append("date_of_visit <= %(to_date)s")
		values["to_date"] = frappe.utils.getdate(to_date)
	where = " AND ".join(conditions)
	# with_amount: "highest bill" / "highest NWP" list only the patients
	# who have that amount at all.
	having = ""
	if cint(with_amount) and sort in ("bill", "nwp"):
		having = f"HAVING {sort} > 0"

	grouped = f"""
		SELECT organization_copy AS hospital, patient_id,
		       MAX(organization) AS organization, MAX(name1) AS patient_name,
		       MAX(gender) AS gender, MAX(age) AS age,
		       COUNT(*) AS claims,
		       SUM(approval_status = 'Approved') AS approved,
		       SUM(approval_status = 'Rejected') AS rejected,
		       SUM(IFNULL(approval_status, '') NOT IN ('Approved', 'Rejected')) AS pending,
		       COUNT(DISTINCT date_of_visit) AS visit_days,
		       SUM(IFNULL(total_actual_final_bill_in_rs, 0)) AS bill,
		       SUM(IFNULL(apf_contribution, 0)) AS nwp,
		       MIN(date_of_visit) AS first_visit, MAX(date_of_visit) AS last_visit
		FROM `tabPatient Claim Form`
		WHERE {where}
		GROUP BY organization_copy, patient_id
		{having}
	"""
	# Safe: where/order_by are built only from fixed strings above
	rows = frappe.db.sql(  # nosemgrep
		f"{grouped} ORDER BY {order_by}, hospital ASC, patient_id ASC LIMIT %(start)s, %(limit)s",
		values,
		as_dict=True,
	)
	# Safe: same fixed strings as above
	totals = frappe.db.sql(  # nosemgrep
		f"""
		SELECT COUNT(*) AS patients,
		       SUM(approved > %(too_many)s) AS many_claims,
		       SUM(bill > 0) AS bill_patients, SUM(nwp > 0) AS nwp_patients,
		       SUM(claims) AS claims, SUM(nwp) AS nwp, SUM(bill) AS bill
		FROM ({grouped}) AS per_patient
		""",
		values,
		as_dict=True,
	)[0]
	return {
		"rows": rows,
		"patients": cint(totals.patients),
		"many_claims": cint(totals.many_claims),
		"bill_patients": cint(totals.bill_patients),
		"nwp_patients": cint(totals.nwp_patients),
		"claims": cint(totals.claims),
		"nwp": flt(totals.nwp),
		"bill": flt(totals.bill),
		"too_many": TOO_MANY_SUBSIDIES_THRESHOLD,
		"max_rows": MAX_PATIENT_ROWS,
	}
