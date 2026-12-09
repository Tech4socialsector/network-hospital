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
	_clear_stale_flags("Same Patient Same Visit", seen)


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


def hospitals_not_sharing_documents():
	"""Hospitals whose claims reach central with (almost) no invoice bill
	files — an organization can choose not to share those files (Org Sync
	Settings > excluded claim fields). For them "approved without invoice
	bill" would flag nearly every claim, so that check is skipped: at least
	10 approved claims and under 5% with a bill file."""
	rows = frappe.db.sql(
		"""
		SELECT organization_copy AS hospital, COUNT(*) AS approved,
		       SUM(IFNULL(upload_final_bill, '') != '') AS with_docs
		FROM `tabPatient Claim Form`
		WHERE approval_status = 'Approved' AND IFNULL(organization_copy, '') != ''
		GROUP BY organization_copy
		""",
		as_dict=True,
	)
	return sorted(r.hospital for r in rows if r.approved >= 10 and (r.with_docs or 0) * 20 < r.approved)


def _detect_approved_missing_document():
	"""Marked Approved but its invoice bill (Upload final bill) is missing —
	one flag per claim, not grouped, since each is its own independent gap.
	The prescription upload is not required, so it is not checked."""
	rows = frappe.get_all(
		"Patient Claim Form",
		filters={"approval_status": "Approved"},
		fields=["name", "organization", "organization_copy", "upload_final_bill"],
	)
	skip = set(hospitals_not_sharing_documents())
	seen = set()
	for r in rows:
		if not r.organization_copy or r.organization_copy in skip:
			continue
		if not r.upload_final_bill:
			seen.add((r.organization_copy, r.name))
			_upsert_flag(
				"Approved Missing Document",
				r.organization,
				r.organization_copy,
				"Approved but the invoice bill is not uploaded",
				r.name,
				match_key=r.name,
			)
	_clear_stale_flags("Approved Missing Document", seen)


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
	flag with its claims, the NWP money on them and a level —
	  High:   NWP paid money and the claims have more than one problem
	  Medium: NWP paid money, one problem
	  Low:    NWP paid nothing (no money has gone out)
	plus this week's progress and the hospitals whose documents check is
	paused because they don't share document files."""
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
		many = any(len(problems.get(c, ())) > 1 for c in claims)
		level = "High" if money > 0 and many else "Medium" if money > 0 else "Low"
		if f.reviewed_by and f.reviewed_by not in names:
			names[f.reviewed_by] = frappe.utils.get_fullname(f.reviewed_by)
		items.append(
			{
				**f,
				"claims": claims,
				"nwp": money,
				"level": level,
				"other_problems": sorted({p for c in claims for p in problems.get(c, ())} - {f.check_type}),
				"reviewed_by_name": names.get(f.reviewed_by) if f.reviewed_by else None,
			}
		)
	week_start = frappe.utils.get_first_day_of_week(frappe.utils.nowdate())
	week = {}
	for f in flags:
		if f.status != "Open" and f.reviewed_on and frappe.utils.getdate(f.reviewed_on) >= week_start:
			week[f.status] = week.get(f.status, 0) + 1
	return {"items": items, "week": week, "paused": hospitals_not_sharing_documents()}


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
	rows = frappe.db.sql(  # nosemgrep: where/order_by are built only from fixed strings above
		f"{grouped} ORDER BY {order_by}, hospital ASC, patient_id ASC LIMIT %(start)s, %(limit)s",
		values,
		as_dict=True,
	)
	totals = frappe.db.sql(  # nosemgrep: same fixed strings as above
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
