import frappe
from frappe import _

# A visit's matched invoices are its own (patient_id + invoice falls inside
# the visit's date range), except that on a same-day OPD/IPD collision the
# invoice is attributed to the IPD visit instead — same rule as the
# "Visit Invoice Matching" report, kept in sync with it.
#
# The Log tables hold every visit and every invoice as-is (so their totals
# can be checked against the hospital's own HMIS) — invoices with no real
# discount (discount_method "none" or blank) are irrelevant to NWP
# contribution tracking, so they're excluded here, at the report level,
# rather than at sync time.
MATCH_CONDITION = """
	oi.patient_id = v.patient_id
	AND oi.invoice_date BETWEEN v.date_of_visit AND IFNULL(v.date_of_discharge, v.date_of_visit)
	AND oi.discount_method IS NOT NULL AND oi.discount_method <> 'none'
	AND (
		v.treatment_category = 'IPD'
		OR NOT EXISTS (
			SELECT 1 FROM `tabBahmni Patient Visit Log` ipd
			WHERE ipd.patient_id = v.patient_id
				AND ipd.treatment_category = 'IPD'
				AND oi.invoice_date BETWEEN ipd.date_of_visit AND IFNULL(ipd.date_of_discharge, ipd.date_of_visit)
		)
	)
"""


# The page's tabs ("All" / "Needs review" / "Returns") — they narrow only
# the table, never the summary cards.
STATUS_FILTERS = {
	"review": lambda r: bool(r.needs_manual_review),
	# medicine returns, and bills with something returned against them
	"returns": lambda r: bool(r.get("is_return") or frappe.utils.flt(r.get("returned_amount"))),
	# a visit or bill that has no claim, with the reason (see _add_claim_status)
	"unclaimed": lambda r: r.get("claim_state") in ("not_claimed", "rejected"),
}
NO_STATUS = "__none__"  # Registration Status filter value for "Not set"


def _check_access():
	# The page shows patient-level HMIS data — only for users who can read
	# the underlying logs (System Manager by default).
	frappe.has_permission("Bahmni Patient Visit Log", "read", throw=True)
	frappe.has_permission("Odoo Invoice Log", "read", throw=True)
	frappe.has_permission("Odoo Return Log", "read", throw=True)


def _parse_filters(filters):
	filters = frappe.parse_json(filters) if isinstance(filters, str) else (filters or {})
	return frappe._dict(filters)


def _status_condition(registration_status, column, values):
	if registration_status == NO_STATUS:
		return f"IFNULL({column}, '') = ''"
	values["registration_status"] = registration_status
	return f"{column} = %(registration_status)s"


def _query_rows(filters):
	"""Every row matching the filters (no row cap) — visits with their
	matched bills, then bills that match no visit. Sorted newest first.
	The tab (status) is NOT applied here — see _filter_status()."""
	patient_id = (filters.get("patient_id") or "").strip()
	treatment_category = (filters.get("treatment_category") or "").strip()
	registration_status = (filters.get("registration_status") or "").strip()
	diagnosis = (filters.get("diagnosis") or "").strip()
	discount_account_head = (filters.get("discount_account_head") or "").strip()
	date_from = filters.get("date_from") or None
	date_to = filters.get("date_to") or None

	visit_conditions = []
	visit_values = {}
	if patient_id:
		visit_conditions.append("(v.patient_id LIKE %(patient_id)s OR v.patient_name LIKE %(patient_id)s)")
		visit_values["patient_id"] = f"%{patient_id}%"
	if treatment_category:
		visit_conditions.append("v.treatment_category = %(treatment_category)s")
		visit_values["treatment_category"] = treatment_category
	if registration_status:
		visit_conditions.append(_status_condition(registration_status, "v.registration_status", visit_values))
	if diagnosis:
		visit_conditions.append("v.diagnosis LIKE %(diagnosis)s")
		visit_values["diagnosis"] = f"%{diagnosis}%"
	if discount_account_head:
		visit_conditions.append("oi.discount_account_head = %(discount_account_head)s")
		visit_values["discount_account_head"] = discount_account_head
	if date_from:
		visit_conditions.append("v.date_of_visit >= %(date_from)s")
		visit_values["date_from"] = date_from
	if date_to:
		visit_conditions.append("v.date_of_visit <= %(date_to)s")
		visit_values["date_to"] = date_to

	# A visit whose only invoice is a no-discount ("none") one isn't a review
	# case — it's just not relevant to NWP tracking, so it's left out of this
	# report entirely rather than flagged. Only a visit with NO invoice at
	# all (of any discount_method) is a genuine "needs manual review" case.
	visit_conditions.append(
		"""(
			oi.invoice_name IS NOT NULL
			OR NOT EXISTS (
				SELECT 1 FROM `tabOdoo Invoice Log` any_oi
				WHERE any_oi.patient_id = v.patient_id
					AND any_oi.invoice_date BETWEEN v.date_of_visit AND IFNULL(v.date_of_discharge, v.date_of_visit)
			)
		)"""
	)

	visit_where = ("WHERE " + " AND ".join(visit_conditions)) if visit_conditions else ""

	# Only fixed SQL fragments from this module are formatted in; every user value is a %(name)s parameter.
	matched_rows = frappe.db.sql(  # nosemgrep
		f"""
		SELECT
			v.visit_id, v.patient_id, v.patient_name, v.age, v.gender, v.treatment_category,
			v.district, v.state, v.date_of_visit, v.date_of_discharge,
			v.visit_status, v.registration_status, v.diagnosis, v.visit_details,
			IFNULL(v.source, 'Bahmni') AS source,
			oi.invoice_name, oi.invoice_date, oi.invoice_total, oi.total_bill,
			oi.discount_amount, oi.discount_method, oi.discount_account_head, oi.doctor_name,
			oi.patient_contribution, oi.hospital_additional_contribution,
			oi.nwp_contribution, oi.other_donor_contribution, oi.other_donor_name,
			oi.mapped_to_patient_claim_form, oi.patient_claim_form,
			oi.returned_amount, IFNULL(oi.fully_returned, 0) AS fully_returned, oi.return_reference,
			CASE
				WHEN oi.invoice_name IS NULL THEN 1
				ELSE 0
			END AS needs_manual_review
		FROM `tabBahmni Patient Visit Log` v
		LEFT JOIN `tabOdoo Invoice Log` oi ON {MATCH_CONDITION}
		{visit_where}
		ORDER BY v.date_of_visit DESC
		""",
		visit_values,
		as_dict=True,
	)

	# Bills that don't fall inside any visit's date range at all (e.g.
	# medicine-only patients) — always "needs review". Skipped when a
	# visit-only filter (type/diagnosis) is on, since a bill with no visit
	# has neither; registration status comes from the bill's own lookup.
	orphan_rows = []
	if not (treatment_category or diagnosis):
		orphan_conditions = [
			f"NOT EXISTS (SELECT 1 FROM `tabBahmni Patient Visit Log` v WHERE {MATCH_CONDITION})",
			"oi.discount_method IS NOT NULL AND oi.discount_method <> 'none'",
		]
		orphan_values = {}
		if patient_id:
			orphan_conditions.append(
				f"(oi.patient_id LIKE %(patient_id)s OR {ORPHAN_PATIENT_NAME} LIKE %(patient_id)s)"
			)
			orphan_values["patient_id"] = f"%{patient_id}%"
		if registration_status:
			orphan_conditions.append(
				_status_condition(registration_status, "oi.bahmni_registration_status", orphan_values)
			)
		if discount_account_head:
			orphan_conditions.append("oi.discount_account_head = %(discount_account_head)s")
			orphan_values["discount_account_head"] = discount_account_head
		if date_from:
			orphan_conditions.append("oi.invoice_date >= %(date_from)s")
			orphan_values["date_from"] = date_from
		if date_to:
			orphan_conditions.append("oi.invoice_date <= %(date_to)s")
			orphan_values["date_to"] = date_to

		# Only fixed SQL fragments from this module are formatted in; every user value is a %(name)s parameter.
		orphan_rows = frappe.db.sql(  # nosemgrep
			f"""
			SELECT
				NULL AS visit_id, oi.patient_id AS patient_id, {ORPHAN_PATIENT_NAME} AS patient_name,
				NULL AS age, NULL AS gender,
				NULL AS treatment_category, NULL AS district, NULL AS state,
				NULL AS date_of_visit, NULL AS date_of_discharge, NULL AS visit_status,
				oi.bahmni_registration_status AS registration_status, NULL AS diagnosis, NULL AS visit_details,
				NULL AS source,
				oi.invoice_name, oi.invoice_date, oi.invoice_total, oi.total_bill,
				oi.discount_amount, oi.discount_method, oi.discount_account_head, oi.doctor_name,
				oi.patient_contribution, oi.hospital_additional_contribution,
				oi.nwp_contribution, oi.other_donor_contribution, oi.other_donor_name,
				oi.mapped_to_patient_claim_form, oi.patient_claim_form,
				oi.returned_amount, IFNULL(oi.fully_returned, 0) AS fully_returned, oi.return_reference,
				-- a bill returned in full has nothing left to review
				IF(IFNULL(oi.fully_returned, 0) = 1, 0, 1) AS needs_manual_review
			FROM `tabOdoo Invoice Log` oi
			WHERE {" AND ".join(orphan_conditions)}
			ORDER BY oi.invoice_date DESC
			""",
			orphan_values,
			as_dict=True,
		)

	matched_rows = _keep_one_visit_per_bill(matched_rows)
	_mark_still_admitted(orphan_rows)
	# Returns have no visit type, diagnosis or account head to filter on.
	return_rows = (
		[] if (treatment_category or diagnosis or discount_account_head) else _medicine_return_rows(filters)
	)
	rows = list(matched_rows) + list(orphan_rows) + return_rows
	for r in rows:
		_add_claim_calculation(r)
	_add_claim_status(rows)
	rows.sort(
		key=lambda r: str(r.get("date_of_visit") or r.get("invoice_date") or r.get("return_date") or ""),
		reverse=True,
	)
	return rows


# A bill with no visit has no name of its own: use the patient's name from
# their latest synced visit, if they have one.
ORPHAN_PATIENT_NAME = """(
	SELECT pv.patient_name FROM `tabBahmni Patient Visit Log` pv
	WHERE pv.patient_id = oi.patient_id AND IFNULL(pv.patient_name, '') <> ''
	ORDER BY pv.date_of_visit DESC LIMIT 1
)"""


def _mark_still_admitted(orphan_rows):
	"""A bill raised while the patient is still admitted (IPD / Day Care visit
	not yet discharged) has no visit covering its date yet, but it isn't a
	problem: it belongs to that admission and becomes part of the claim once
	the patient is discharged. Show the admission and leave it out of review."""
	patient_ids = list({r.patient_id for r in orphan_rows if r.patient_id})
	if not patient_ids:
		return
	admissions = {}
	for v in frappe.get_all(
		"Bahmni Patient Visit Log",
		filters={"patient_id": ["in", patient_ids], "visit_status": "Active"},
		fields=["visit_id", "patient_id", "treatment_category", "date_of_visit"],
		order_by="date_of_visit desc",
	):
		admissions.setdefault(v.patient_id, []).append(v)
	for r in orphan_rows:
		bill_date = str(r.invoice_date or "")
		visit = next(
			(v for v in admissions.get(r.patient_id, []) if str(v.date_of_visit or "") <= bill_date),
			None,
		)
		r.admitted_visit_id = visit.visit_id if visit else None
		r.admitted_type = visit.treatment_category if visit else None
		r.admitted_since = visit.date_of_visit if visit else None
		if visit:
			r.needs_manual_review = 0


def _add_claim_status(rows):
	"""For every visit/bill row: the Patient Registration and Patient Claim
	Form it became, or in plain words why it didn't (yet). Sets
	registration_id / registration_reason, and claim_id / claim_approval /
	claim_state ("claimed", "rejected", "not_claimed") / claim_reason.
	Medicine return rows get none of these."""
	rows = [r for r in rows if not r.get("is_return")]
	patient_ids = list({r.patient_id for r in rows if r.get("patient_id")})
	registrations = {}
	if patient_ids:
		for reg in frappe.get_all(
			"Patient Registration",
			filters={"patient_id": ["in", patient_ids]},
			fields=["name", "patient_id"],
			order_by="creation asc",
		):
			registrations.setdefault(reg.patient_id, reg.name)

	# A bill's claim: the one it is linked to (one claim per visit), else —
	# for a claim made one per bill before that — the claim whose Invoice
	# number is that bill (a standing claim wins over a rejected one).
	bills = list({r.invoice_name for r in rows if r.get("invoice_name")})
	linked = {r.patient_claim_form for r in rows if r.get("patient_claim_form")}
	by_bill = {}
	claim_docs = {}
	if bills or linked:
		filters = [["invoice_number", "in", bills or [""]]]
		or_filters = [["name", "in", list(linked) or [""]]]
		for claim in frappe.get_all(
			"Patient Claim Form",
			or_filters=filters + or_filters,
			fields=["name", "invoice_number", "approval_status"],
			order_by="creation asc",
		):
			claim_docs[claim.name] = claim
			kept = by_bill.get(claim.invoice_number)
			if not kept or (kept.approval_status == REJECTED and claim.approval_status != REJECTED):
				by_bill[claim.invoice_number] = claim

	def claim_for(r):
		if r.get("patient_claim_form") and r.patient_claim_form in claim_docs:
			return claim_docs[r.patient_claim_form]
		return by_bill.get(r.get("invoice_name")) if r.get("invoice_name") else None

	# A visit whose claim is already approved: a bill of it not in that claim
	# came later, and is left for a person (the sync never changes an
	# approved claim).
	approved_visit_claim = {}
	for r in rows:
		claim = claim_for(r)
		if r.get("visit_id") and claim and claim.approval_status == "Approved":
			approved_visit_claim[r.visit_id] = claim.name

	for r in rows:
		r.registration_id = registrations.get(r.get("patient_id"))
		r.registration_reason = None if r.registration_id else _registration_reason(r)
		claim = claim_for(r)
		r.claim_id = claim.name if claim else None
		r.claim_approval = claim.approval_status if claim else None
		r.approved_visit_claim = approved_visit_claim.get(r.get("visit_id"))
		r.claim_state, r.claim_reason = _claim_reason(r, claim)


def _registration_reason(r):
	if not r.get("patient_id"):
		return _("No patient ID on the Odoo bill")
	if r.get("visit_id"):
		return _("Made at the next sync")
	return _("No Bahmni visit synced for this patient")


def _claim_reason(r, claim):
	"""(claim_state, reason) for one row — the first reason that applies, in
	the same order the sync's mapping checks them."""
	if not r.get("invoice_name"):
		return "not_claimed", _("No bill for this visit, and a claim needs a bill")
	if claim and claim.approval_status != REJECTED:
		return "claimed", None
	if claim:
		return "rejected", _("The claim for this bill was rejected")
	if frappe.utils.cint(r.get("mapped_to_patient_claim_form")):
		# claimed before claims recorded their bill number
		return "claimed", _("Claimed (the claim has no bill number)")
	if not r.get("discount_method") or r.get("discount_method") == "none":
		return "not_claimed", _("No discount: the patient paid the full bill, so NWP has nothing to pay")
	if frappe.utils.cint(r.get("fully_returned")):
		return "not_claimed", _("The whole bill was returned in Odoo")
	if not r.get("patient_id"):
		return "not_claimed", _("No patient ID on the Odoo bill")
	if r.get("admitted_visit_id"):
		return "not_claimed", _("Patient still admitted ({0} since {1}): claimed after discharge").format(
			r.get("admitted_type") or "", frappe.utils.formatdate(r.get("admitted_since"))
		)
	if not r.get("visit_id"):
		return "not_claimed", _("No Bahmni visit on the bill date: needs review")
	if r.get("treatment_category") in ADMISSION_TYPES and r.get("visit_status") == "Active":
		return "not_claimed", _("Patient still admitted: one claim for the whole stay is made at discharge")
	if r.get("approved_visit_claim"):
		return "not_claimed", _(
			"This visit's claim {0} is already approved; this bill came later and needs review"
		).format(r.approved_visit_claim)
	if not r.get("registration_id"):
		return "not_claimed", _("Patient Registration not made yet: made at the next sync")
	return "not_claimed", _("Made at the next sync")


def _no_discount_rows(filters):
	"""Bills with no discount (the patient paid in full). They are outside
	the programme, so the page leaves them out of every card and tab except
	"Not claimed", where they show with that reason. Skipped when a filter
	only a discounted bill or a visit has (type, diagnosis, account head)
	is on."""
	if any(
		(filters.get(f) or "").strip() for f in ("treatment_category", "diagnosis", "discount_account_head")
	):
		return []
	conditions = [
		"(oi.discount_method IS NULL OR oi.discount_method IN ('', 'none'))",
		"IFNULL(oi.mapped_to_patient_claim_form, 0) = 0",
	]
	values = {}
	patient_id = (filters.get("patient_id") or "").strip()
	if patient_id:
		conditions.append(f"(oi.patient_id LIKE %(patient_id)s OR {ORPHAN_PATIENT_NAME} LIKE %(patient_id)s)")
		values["patient_id"] = f"%{patient_id}%"
	registration_status = (filters.get("registration_status") or "").strip()
	if registration_status:
		conditions.append(_status_condition(registration_status, "oi.bahmni_registration_status", values))
	if filters.get("date_from"):
		conditions.append("oi.invoice_date >= %(date_from)s")
		values["date_from"] = filters.get("date_from")
	if filters.get("date_to"):
		conditions.append("oi.invoice_date <= %(date_to)s")
		values["date_to"] = filters.get("date_to")

	# Only fixed text goes into the query; every value typed in a filter is
	# passed separately as a parameter.
	rows = frappe.db.sql(  # nosemgrep
		f"""
		SELECT
			oi.patient_id, {ORPHAN_PATIENT_NAME} AS patient_name,
			oi.bahmni_registration_status AS registration_status,
			oi.invoice_name, oi.invoice_date, oi.invoice_total, oi.total_bill,
			oi.discount_amount, oi.discount_method, oi.discount_account_head, oi.doctor_name,
			oi.patient_contribution, oi.hospital_additional_contribution,
			oi.nwp_contribution, oi.other_donor_contribution, oi.other_donor_name,
			oi.mapped_to_patient_claim_form, oi.patient_claim_form,
			oi.returned_amount, IFNULL(oi.fully_returned, 0) AS fully_returned, oi.return_reference,
			0 AS needs_manual_review
		FROM `tabOdoo Invoice Log` oi
		WHERE {" AND ".join(conditions)}
		""",
		values,
		as_dict=True,
	)
	# the visit the bill falls in, if there is one (same rule as for returns)
	for r in rows:
		r.return_date = r.invoice_date
	_attach_returns_to_visits(rows)
	for r in rows:
		r.return_date = None
		r.no_discount = 1
		_add_claim_calculation(r)
	_add_claim_status(rows)
	return rows


def _unclaimed_rows(filters, all_rows):
	"""The "Not claimed" tab: every row without a claim, plus the
	no-discount bills the other tabs leave out."""
	rows = _filter_status(all_rows, "unclaimed") + _no_discount_rows(filters)
	_sort_rows(rows)
	return rows


def _sort_rows(rows):
	rows.sort(
		key=lambda r: str(r.get("date_of_visit") or r.get("invoice_date") or r.get("return_date") or ""),
		reverse=True,
	)


def _rows_for_tab(filters, all_rows):
	status = (filters.get("status") or "").strip()
	if status == "unclaimed":
		return _unclaimed_rows(filters, all_rows)
	return _filter_status(all_rows, status)


# A return has no name or status of its own: the patient's latest visit has.
RETURN_PATIENT_NAME = ORPHAN_PATIENT_NAME.replace("oi.patient_id", "r.patient_id")
RETURN_PATIENT_STATUS = """(
	SELECT pv.registration_status FROM `tabBahmni Patient Visit Log` pv
	WHERE pv.patient_id = r.patient_id AND IFNULL(pv.registration_status, '') <> ''
	ORDER BY pv.date_of_visit DESC LIMIT 1
)"""


def _medicine_return_rows(filters):
	"""Medicine returns that Odoo doesn't link to any bill (mostly unused IP
	medicines handed back at discharge). They carry no discount, so the
	Network Hospital / hospital / donor amounts don't change — they only
	bring the bill total and what patients paid down. Shown as minus rows
	under the patient's visit. (A return made against a bill is already
	taken off that bill.)"""
	conditions = [
		"IFNULL(r.against_invoice, '') = ''",
		"IFNULL(r.state, 'posted') = 'posted'",
	]
	values = {}
	patient_id = (filters.get("patient_id") or "").strip()
	if patient_id:
		conditions.append(f"(r.patient_id LIKE %(patient_id)s OR {RETURN_PATIENT_NAME} LIKE %(patient_id)s)")
		values["patient_id"] = f"%{patient_id}%"
	registration_status = (filters.get("registration_status") or "").strip()
	if registration_status:
		conditions.append(_status_condition(registration_status, RETURN_PATIENT_STATUS, values))
	if filters.get("date_from"):
		conditions.append("r.return_date >= %(date_from)s")
		values["date_from"] = filters.get("date_from")
	if filters.get("date_to"):
		conditions.append("r.return_date <= %(date_to)s")
		values["date_to"] = filters.get("date_to")

	rows = frappe.db.sql(
		f"""
		SELECT
			r.return_name, r.return_date, r.reason, r.package_and_service,
			r.patient_id, {RETURN_PATIENT_NAME} AS patient_name,
			{RETURN_PATIENT_STATUS} AS registration_status,
			-r.total_amount AS total_bill,
			-IFNULL(r.discount_amount, 0) AS discount_amount,
			-(r.total_amount - IFNULL(r.discount_amount, 0)) AS patient_contribution,
			0 AS nwp_contribution, 0 AS hospital_additional_contribution, 0 AS other_donor_contribution,
			r.discount_account_head,
			-- a return that reverses a discount without saying which bill
			-- needs a person to look at it
			IF(IFNULL(r.discount_amount, 0) <> 0, 1, 0) AS needs_manual_review
		FROM `tabOdoo Return Log` r
		WHERE {" AND ".join(conditions)}
		""",
		values,
		as_dict=True,
	)
	_attach_returns_to_visits(rows)
	# Only returns from a visit with a discounted bill belong in this report —
	# a patient who paid in full is outside the programme.
	tracked = _visits_with_discounted_bill([r.visit_id for r in rows if r.visit_id])
	rows = [r for r in rows if r.visit_id in tracked]
	for r in rows:
		r.is_return = 1
		r.invoice_name = None
	return rows


def _visits_with_discounted_bill(visit_ids):
	"""Of these visits, the ones with at least one discounted bill (an
	admission still running counts every bill since it began)."""
	if not visit_ids:
		return set()
	return set(
		frappe.db.sql(
			"""
			SELECT DISTINCT v.visit_id
			FROM `tabBahmni Patient Visit Log` v
			JOIN `tabOdoo Invoice Log` oi
				ON oi.patient_id = v.patient_id
				AND oi.discount_method IS NOT NULL AND oi.discount_method <> 'none'
				AND oi.invoice_date >= v.date_of_visit
				AND (oi.invoice_date <= IFNULL(v.date_of_discharge, v.date_of_visit) OR v.visit_status = 'Active')
			WHERE v.visit_id IN %(visits)s
			""",
			{"visits": list(set(visit_ids))},
			pluck=True,
		)
	)


def _attach_returns_to_visits(rows):
	"""The visit a return belongs to: the one whose dates cover the return
	date, or the admission the patient is still in."""
	patient_ids = list({r.patient_id for r in rows if r.patient_id})
	visits = {}
	for v in frappe.get_all(
		"Bahmni Patient Visit Log",
		filters={"patient_id": ["in", patient_ids or [""]]},
		fields=[
			"visit_id",
			"patient_id",
			"treatment_category",
			"date_of_visit",
			"date_of_discharge",
			"visit_status",
			"source",
		],
		order_by="date_of_visit desc",
	):
		visits.setdefault(v.patient_id, []).append(v)

	def covers(v, day):
		start = str(v.date_of_visit or "")
		end = str(v.date_of_discharge or "") or (day if v.visit_status == "Active" else start)
		return start <= day <= end

	for r in rows:
		day = str(r.return_date or "")
		candidates = [v for v in visits.get(r.patient_id, []) if covers(v, day)]
		# an admission first, then any visit that day
		candidates.sort(key=lambda v: (_VISIT_PRIORITY.get(v.treatment_category, 2), v.source == "Bill Only"))
		v = candidates[0] if candidates else None
		r.visit_id = v.visit_id if v else None
		r.treatment_category = v.treatment_category if v else None
		r.date_of_visit = v.date_of_visit if v else None
		r.date_of_discharge = v.date_of_discharge if v else None
		r.source = v.source if v else None


def _filter_status(rows, status):
	match = STATUS_FILTERS.get((status or "").strip())
	return [r for r in rows if match(r)] if match else rows


def _add_claim_calculation(row):
	"""The claim form's calculation for one bill, so the page reads the
	same as the claim it becomes (see _claim_values_from_hmis and
	patient_registration_claim._recalculate_contributions):
	NWP is needed when the bill carries a Network Hospital share, and the
	default hospital contribution is Total bill - bill at NWP agreed rates.
	A bill from the HMIS has no separate agreed-rate total (it is the total
	bill), so its default hospital contribution is 0."""
	flt = frappe.utils.flt
	if not row.get("invoice_name"):
		row["requires_nwp"] = None
		row["hospital_default_contribution"] = None
		return
	requires_nwp = flt(row.get("nwp_contribution")) > 0
	agreed_rate_total = flt(row.get("total_bill")) if requires_nwp else 0
	row["requires_nwp"] = "Yes" if requires_nwp else "No"
	row["hospital_default_contribution"] = (
		max(0, flt(row.get("total_bill")) - agreed_rate_total) if requires_nwp else 0
	)


def _summary(rows):
	"""Totals for the cards. Amounts are added up once per bill (a bill is
	never counted twice even if it appears on more than one row)."""
	flt = frappe.utils.flt
	bills = {}
	for r in rows:
		if r.invoice_name and r.invoice_name not in bills:
			bills[r.invoice_name] = r
	bill_rows = list(bills.values())
	return_rows = [r for r in rows if r.get("is_return")]
	total = lambda field, items=bill_rows: flt(sum(flt(r.get(field)) for r in items), 2)  # noqa: E731
	# Medicine returns (minus amounts) come off the bill total, the discount
	# and what patients paid; they carry no Network Hospital / donor share.
	net = lambda field: flt(total(field) + total(field, return_rows), 2)  # noqa: E731

	donors = {}
	for r in bill_rows:
		if flt(r.other_donor_contribution):
			name = r.other_donor_name or "Other donor"
			donors[name] = flt(donors.get(name, 0) + flt(r.other_donor_contribution), 2)

	heads = {}
	for r in bill_rows:
		heads.setdefault(r.discount_account_head or "(no account head)", []).append(r)
	by_account_head = sorted(
		(
			{
				"account_head": head,
				"bills": len(items),
				"total_bill": total("total_bill", items),
				"discount": total("discount_amount", items),
				"nwp": total("nwp_contribution", items),
				"hospital_default": total("hospital_default_contribution", items),
				"hospital": total("hospital_additional_contribution", items),
				"other_donor": total("other_donor_contribution", items),
			}
			for head, items in heads.items()
		),
		key=lambda h: -h["discount"],
	)

	# A return row only points at the visit it belongs to — it doesn't add one.
	visits = {r.visit_id: r.source for r in rows if r.visit_id and not r.get("is_return")}
	return {
		"rows": len(rows),
		"visits": len(visits),
		"bahmni_visits": sum(1 for src in visits.values() if src != "Bill Only"),
		"bill_only_visits": sum(1 for src in visits.values() if src == "Bill Only"),
		"bills": len(bill_rows),
		"patients": len({r.patient_id for r in rows if r.patient_id}),
		"review": sum(1 for r in rows if r.needs_manual_review),
		"bills_without_visit": len(
			{r.invoice_name for r in rows if r.invoice_name and not r.visit_id and r.needs_manual_review}
		),
		"bills_still_admitted": len({r.invoice_name for r in rows if r.get("admitted_visit_id")}),
		"visits_without_bill": len(
			{r.visit_id for r in rows if r.visit_id and not r.invoice_name and not r.get("is_return")}
		),
		"returns": len(return_rows),
		"returned_amount": -total("total_bill", return_rows),
		"bills_returned": sum(1 for r in bill_rows if flt(r.get("returned_amount"))),
		"bills_fully_returned": sum(1 for r in bill_rows if r.get("fully_returned")),
		"returned_on_bills": flt(sum(flt(r.get("returned_amount")) for r in bill_rows), 2),
		"total_bill": net("total_bill"),
		"discount": net("discount_amount"),
		"patient_contribution": net("patient_contribution"),
		"nwp_contribution": total("nwp_contribution"),
		"bills_need_nwp": sum(1 for r in bill_rows if r.get("requires_nwp") == "Yes"),
		"hospital_default_contribution": total("hospital_default_contribution"),
		"hospital_additional_contribution": total("hospital_additional_contribution"),
		"other_donor_contribution": total("other_donor_contribution"),
		"donors": donors,
		"by_account_head": by_account_head,
	}


@frappe.whitelist(methods=["POST"])
def get_details(filters: dict | str | None = None, start: int = 0, page_length: int = 50):
	"""One page of the chosen tab's rows, plus the summary cards for ALL rows
	matching the filters — the cards stay the same whichever tab or page is
	showing — and how many rows each tab has."""
	_check_access()
	filters = _parse_filters(filters)
	all_rows = _query_rows(filters)
	unclaimed = _unclaimed_rows(filters, all_rows)
	status = (filters.get("status") or "").strip()
	rows = unclaimed if status == "unclaimed" else _filter_status(all_rows, status)
	start = max(0, frappe.utils.cint(start))
	page_length = min(max(1, frappe.utils.cint(page_length) or 50), 500)
	tab_counts = {
		"": len(all_rows),
		**{tab: len(_filter_status(all_rows, tab)) for tab in STATUS_FILTERS},
		"unclaimed": len(unclaimed),
	}
	return {
		"rows": rows[start : start + page_length],
		"total_rows": len(rows),
		"summary": _summary(all_rows),
		"tab_counts": tab_counts,
	}


@frappe.whitelist(methods=["GET"])
def get_filter_options():
	"""Choices for the page's dropdown filters, read from the data itself
	(so a new account head or status shows up without a code change), plus
	when each hospital's HMIS sync last ran."""
	_check_access()
	statuses = frappe.db.sql(
		"""
		SELECT DISTINCT s FROM (
			SELECT registration_status AS s FROM `tabBahmni Patient Visit Log`
			UNION SELECT bahmni_registration_status FROM `tabOdoo Invoice Log`
		) t WHERE IFNULL(s, '') <> '' ORDER BY s
		""",
		pluck=True,
	)
	account_heads = frappe.db.sql(
		"""
		SELECT DISTINCT discount_account_head FROM `tabOdoo Invoice Log`
		WHERE IFNULL(discount_account_head, '') <> ''
			AND discount_method IS NOT NULL AND discount_method <> 'none'
		ORDER BY discount_account_head
		""",
		pluck=True,
	)
	date_range = frappe.db.sql(
		"""
		SELECT MIN(d), MAX(d) FROM (
			SELECT date_of_visit AS d FROM `tabBahmni Patient Visit Log`
			UNION ALL SELECT invoice_date FROM `tabOdoo Invoice Log`
		) t
		"""
	)[0]
	visit_types = frappe.db.sql(
		"""SELECT DISTINCT treatment_category FROM `tabBahmni Patient Visit Log`
		WHERE IFNULL(treatment_category, '') <> '' ORDER BY treatment_category""",
		pluck=True,
	)
	syncs = frappe.get_all(
		"HMIS Sync Settings",
		filters={"enable_hmis_sync": 1},
		fields=["hospital_name", "last_run_at", "last_run_status"],
		order_by="hospital_name",
	)
	return {
		"registration_statuses": statuses,
		"account_heads": account_heads,
		"visit_types": visit_types,
		"first_date": date_range[0],
		"last_date": date_range[1],
		"syncs": syncs,
	}


EXPORT_COLUMNS = [
	("visit_id", "OP/IP ID"),
	("source", "Visit Source"),
	("patient_id", "Patient ID"),
	("patient_name", "Patient Name"),
	("treatment_category", "Visit Type"),
	("date_of_visit", "Date Of Visit"),
	("date_of_discharge", "Date Of Discharge"),
	("visit_status", "Visit Status"),
	("registration_status", "Registration Status"),
	("diagnosis", "Diagnosis"),
	("invoice_name", "Invoice Name"),
	("invoice_date", "Invoice Date"),
	("total_bill", "Total Bill"),
	("discount_amount", "Discount Amount"),
	("discount_method", "Discount Method"),
	("discount_account_head", "Discount Account Head"),
	("doctor_name", "Doctor Name"),
	("invoice_total", "Invoice Total"),
	("patient_contribution", "Patient Contribution"),
	("requires_nwp", "Does It Require NWP Contribution"),
	("hospital_default_contribution", "Hospital Contribution (Default)"),
	("hospital_additional_contribution", "Hospital Contribution (Additional)"),
	("nwp_contribution", "NWP Contribution"),
	("other_donor_contribution", "Other Donor Contribution"),
	("other_donor_name", "Other Donor Name"),
	("returned_amount", "Returned Against This Bill"),
	("fully_returned", "Bill Fully Returned"),
	("return_reference", "Return Reference"),
	("return_name", "Medicine Return No."),
	("return_date", "Return Date"),
	("registration_id", "Patient Registration"),
	("registration_reason", "Why No Patient Registration"),
	("mapped_to_patient_claim_form", "Mapped To Claim Form"),
	("claim_id", "Patient Claim Form"),
	("claim_approval", "Claim Approval Status"),
	("claim_reason", "Why No Claim"),
	("needs_manual_review", "Needs Manual Review"),
]

BOOL_FIELDS = {"mapped_to_patient_claim_form", "needs_manual_review", "fully_returned"}


@frappe.whitelist(methods=["POST"])
def export_xlsx(filters: dict | str | None = None):
	from frappe.desk.utils import provide_binary_file
	from frappe.utils.xlsxutils import make_xlsx

	_check_access()
	filters = _parse_filters(filters)
	rows = _rows_for_tab(filters, _query_rows(filters))

	data = [[label for _fieldname, label in EXPORT_COLUMNS]]
	for row in rows:
		line = []
		for fieldname, _label in EXPORT_COLUMNS:
			value = row.get(fieldname)
			if fieldname in BOOL_FIELDS:
				value = "Yes" if frappe.utils.cint(value) else "No"
			elif value is None:
				value = ""
			line.append(value)
		data.append(line)

	xlsx_file = make_xlsx(data, "Visit Invoice Details")
	provide_binary_file(f"Visit-Invoice-Details-{frappe.utils.today()}", "xlsx", xlsx_file.getvalue())


# ---------------------------------------------------------------------------
# Mapping into Patient Registration / Patient Claim Form. Runs once per sync,
# right after both logs are synced for that hospital — only ever reads
# unmapped rows, so it's safe to call every run; already-mapped rows are
# never touched again.
# ---------------------------------------------------------------------------

REJECTED = "Rejected"
TYPE_OF_SERVICE_MAP = {
	"OPD": "Out Patient Service",
	"IPD": "In Patient Service",
	"Day Care": "Day Care Service",
}


def _registration_gender(gender):
	"""Bahmni says "Other"; Patient Registration's options are Male /
	Female / Others — anything else is left blank rather than failing the
	whole mapping run on one patient."""
	gender = (gender or "").strip().title()
	if gender in ("Other", "Others"):
		return "Others"
	return gender if gender in ("Male", "Female") else ""


def _get_or_create_patient_registration(visit, hospital_name, organization):
	"""One Patient Registration per patient, for life (same rule the
	doctype's own validate() enforces) — reused across every visit of
	theirs, never duplicated."""
	existing = frappe.db.get_value("Patient Registration", {"patient_id": visit.patient_id})
	if existing:
		return existing

	from nwp.nwp.doctype.patient_registration.patient_registration import get_or_create_location

	doc = frappe.new_doc("Patient Registration")
	doc.patient_id = visit.patient_id
	doc.name1 = visit.patient_name
	doc.hospital_name = hospital_name
	doc.organization = organization
	doc.age = visit.age
	doc.gender = _registration_gender(visit.gender)

	district = (visit.district or "").strip()
	state = (visit.state or "").strip()
	if district and state:
		try:
			state_name = get_or_create_location("State List", state.title())
			doc.state = state_name
			doc.district = get_or_create_location("District List", district.title(), {"state": state_name})
		except Exception:
			frappe.log_error(title="HMIS sync: state/district lookup failed for Patient Registration")

	doc.insert(ignore_permissions=True)
	return doc.name


def _map_visits_to_registration(hospital_name, organization):
	unmapped = frappe.db.sql(
		"""
		SELECT name, patient_id, patient_name, age, gender, district, state
		FROM `tabBahmni Patient Visit Log`
		WHERE IFNULL(mapped_to_patient_registration, 0) = 0
		""",
		as_dict=True,
	)
	for visit in unmapped:
		if not visit.patient_id:
			continue
		_get_or_create_patient_registration(visit, hospital_name, organization)
		frappe.db.set_value("Bahmni Patient Visit Log", visit.name, "mapped_to_patient_registration", 1)


def _get_or_create_doctor(doctor_name):
	"""Treating Doctor Name on Patient Claim Form is a Link to the Doctor
	master list, not free text — create one if this name hasn't been seen
	before. Sourced from Odoo's own account_move.doctor_name (a real
	res_partner record, is_doctor=True) — reliable, unlike Bahmni's
	encounter data where most entries are logged under a shared ward/
	counter account rather than the individual doctor's own login."""
	doctor_name = (doctor_name or "").strip()
	if not doctor_name:
		return None
	if frappe.db.exists("Doctor", doctor_name):
		return doctor_name
	doc = frappe.new_doc("Doctor")
	doc.name = doctor_name
	doc.insert(ignore_permissions=True)
	return doc.name


# The bill + visit columns a claim is built from.
CLAIM_SOURCE_COLUMNS = """
	oi.name, oi.patient_id, oi.invoice_date, oi.total_bill, oi.doctor_name,
	oi.patient_contribution, oi.hospital_additional_contribution,
	oi.nwp_contribution, oi.other_donor_contribution, oi.other_donor_name,
	oi.package_and_service, oi.bahmni_registration_status,
	IFNULL(oi.fully_returned, 0) AS fully_returned, oi.return_reference,
	v.treatment_category, v.date_of_visit, v.date_of_discharge, v.diagnosis,
	v.registration_status, v.name AS visit_name, IFNULL(v.source, 'Bahmni') AS visit_source
"""

# When one bill falls inside two visits (e.g. an OPD and a Day Care visit
# on the same day), the claim always uses the same one: IPD, then Day Care,
# then OPD; a real Bahmni visit before a Bill Only one; then the earliest.
_VISIT_PRIORITY = {"IPD": 0, "Day Care": 1}


def _visit_rank(treatment_category, source, date_of_visit, visit_name):
	"""Sort key for the rule above — smaller is preferred."""
	return (
		_VISIT_PRIORITY.get(treatment_category, 2),
		source == "Bill Only",
		str(date_of_visit or ""),
		str(visit_name or ""),
	)


def _keep_one_visit_per_bill(rows):
	"""The page's rows: a bill inside two visits (an OPD and a Day Care
	visit opened the same day, or one IPD stay ending as the next begins)
	is listed once, under the visit its claim is made from. Visit rows
	without a bill are kept as they are."""
	best = {}
	for i, r in enumerate(rows):
		if not r.get("invoice_name"):
			continue
		rank = _visit_rank(
			r.get("treatment_category"), r.get("source"), r.get("date_of_visit"), r.get("visit_id")
		)
		if r.invoice_name not in best or rank < best[r.invoice_name][0]:
			best[r.invoice_name] = (rank, i)
	keep = {i for _rank, i in best.values()}
	return [r for i, r in enumerate(rows) if not r.get("invoice_name") or i in keep]


def _one_row_per_bill(rows, key="name"):
	"""Keeps one row per bill (or per claim, with key="pcf_name") — the
	visit chosen by the rule above — so a bill matching two visits never
	makes two claims, and a claim is never compared against two visits."""
	ordered = sorted(
		rows, key=lambda r: _visit_rank(r.treatment_category, r.visit_source, r.date_of_visit, r.visit_name)
	)
	chosen = {}
	for r in ordered:
		chosen.setdefault(r[key], r)
	return list(chosen.values())


def _claim_values_from_hmis(row):
	"""Everything a claim takes from the HMIS — used both when the claim is
	made and when an edit in the HMIS updates it, so the two never differ.
	Amounts, dates and the split always follow the HMIS. Text fields
	(diagnosis, doctor, eligibility, package, type) are only set when the
	HMIS actually has a value, so a blank in the HMIS never wipes out what
	staff typed."""
	flt = frappe.utils.flt
	is_apf_bill = flt(row.nwp_contribution) > 0
	type_of_service = TYPE_OF_SERVICE_MAP.get(row.treatment_category)
	values = {
		"invoice_number": row.name,  # the Odoo bill number
		"invoice_date": row.invoice_date,
		"date_of_visit": row.date_of_visit,
		# Same rules the claim form applies on save (patient_claim_form.py):
		# only In Patient keeps its own discharge date; the NWP agreed-rate
		# total is 0 unless it's a Network Hospital bill.
		"date_of_discharge": row.date_of_discharge
		if type_of_service == "In Patient Service"
		else row.date_of_visit,
		"total_actual_final_bill_in_rs": row.total_bill,
		"total_bill_at_apf_agreed_rates_mou": row.total_bill if is_apf_bill else 0,
		"patient_contribution_yes": row.patient_contribution,
		"additional_hospital_contribution": row.hospital_additional_contribution,
		"does_it_require_apf_contribution": "Yes" if is_apf_bill else "No",
		"apf_contribution": row.nwp_contribution if is_apf_bill else 0,
		"other_donor_contribution": 0 if is_apf_bill else row.other_donor_contribution,
		"other_donor_name": None if is_apf_bill else row.other_donor_name,
	}
	optional = {
		"type_of_service": type_of_service,
		"final_diagnosis": row.diagnosis,
		"treating_doctor_name": _get_or_create_doctor(row.doctor_name),
		# Eligibility = the patient's registration status in Bahmni
		# (Tribal / Non-Tribal), from the visit, else from the bill's lookup.
		"why_this_patient_is_eligible_for_subsidy_for_this_service": row.registration_status
		or row.bahmni_registration_status,
		"package_and_service": row.package_and_service,
	}
	values.update({k: v for k, v in optional.items() if v not in (None, "")})
	return values


# A claim still open for a decision — the only kind the sync may change or
# reject. An Approved claim is never changed here.
OPEN_CLAIM_STATUSES = ("Pending for approval", "Sent back for revision")

# Visits a patient stays in: claimed only once discharged, so every day's
# bills are in the one claim.
ADMISSION_TYPES = ("IPD", "Day Care")


def _bills_by_visit(patient_ids):
	"""{visit name: [bill rows]} for these patients — every discounted bill,
	under the one visit it belongs to (the rule in _one_row_per_bill)."""
	if not patient_ids:
		return {}
	# Only fixed text goes into the query; values are passed as parameters.
	rows = frappe.db.sql(  # nosemgrep
		f"""
		SELECT {CLAIM_SOURCE_COLUMNS},
			IFNULL(oi.mapped_to_patient_claim_form, 0) AS mapped, oi.patient_claim_form,
			v.visit_id, v.visit_status
		FROM `tabOdoo Invoice Log` oi
		JOIN `tabBahmni Patient Visit Log` v ON {MATCH_CONDITION}
		WHERE oi.patient_id IN %(patients)s
		""",
		{"patients": list(patient_ids)},
		as_dict=True,
	)
	visits = {}
	for row in _one_row_per_bill(rows):
		visits.setdefault(row.visit_name, []).append(row)
	for bills in visits.values():
		bills.sort(key=lambda b: (str(b.invoice_date or ""), b.name))
	return visits


def _visit_claim_values(bills):
	"""One claim for the whole visit: its bills added together, the visit's
	own details from the visit. Built from the per-bill values
	(_claim_values_from_hmis) so both follow the same rules."""
	flt = frappe.utils.flt
	per_bill = [_claim_values_from_hmis(b) for b in bills]
	if len(bills) == 1:
		return per_bill[0]

	def total(field):
		return round(sum(flt(v.get(field)) for v in per_bill))

	is_apf_visit = any(v["does_it_require_apf_contribution"] == "Yes" for v in per_bill)
	donors = {}
	for v in per_bill:
		if v.get("other_donor_name") and flt(v.get("other_donor_contribution")):
			donors[v["other_donor_name"]] = donors.get(v["other_donor_name"], 0) + flt(
				v["other_donor_contribution"]
			)
	values = dict(per_bill[0])  # the visit's own fields (dates, type, diagnosis, ...)
	values.update(
		{
			"invoice_number": ", ".join(b.name for b in bills),
			"invoice_date": max(b.invoice_date for b in bills),
			"total_actual_final_bill_in_rs": total("total_actual_final_bill_in_rs"),
			"total_bill_at_apf_agreed_rates_mou": total("total_actual_final_bill_in_rs")
			if is_apf_visit
			else 0,
			"patient_contribution_yes": total("patient_contribution_yes"),
			"additional_hospital_contribution": total("additional_hospital_contribution"),
			"does_it_require_apf_contribution": "Yes" if is_apf_visit else "No",
			"apf_contribution": total("apf_contribution") if is_apf_visit else 0,
			# the claim form keeps only one side: NWP or another donor
			"other_donor_contribution": 0 if is_apf_visit else total("other_donor_contribution"),
			"other_donor_name": None if is_apf_visit else (max(donors, key=donors.get) if donors else None),
		}
	)
	doctor = next((v["treating_doctor_name"] for v in per_bill if v.get("treating_doctor_name")), None)
	if doctor:
		values["treating_doctor_name"] = doctor
	packages = [f"{b.name}:\n{b.package_and_service}" for b in bills if (b.package_and_service or "").strip()]
	if packages:
		values["package_and_service"] = "\n\n".join(packages)
	return values


def _claims_for_bills(bills):
	"""Every claim (any status) holding one of these bills: linked from the
	bill, or — for a claim made before claims were per visit — whose
	Invoice number is that one bill. Oldest first."""
	names = {b.patient_claim_form for b in bills if b.patient_claim_form}
	names.update(
		frappe.get_all(
			"Patient Claim Form", filters={"invoice_number": ["in", [b.name for b in bills]]}, pluck="name"
		)
	)
	if not names:
		return []
	return frappe.get_all(
		"Patient Claim Form",
		filters={"name": ["in", list(names)]},
		fields=["name", "approval_status", "creation"],
		order_by="creation asc",
	)


def _sync_visit_claims(organization, patient_ids, errors):
	"""One claim per visit, holding all of the visit's discounted bills.
	For each visit of these patients:
	  - an IPD / Day Care stay still running gets no claim yet (claimed at
	    discharge, with every day's bills);
	  - no claim yet: one is made;
	  - claims made one per bill (before this rule): the oldest is kept and
	    becomes the visit's claim; the others are set to Rejected with a note
	    "merged into ..." — never deleted;
	  - the visit's claim always shows the visit's current bills and amounts;
	  - an Approved claim is never changed (new bills of that visit are left
	    for a person to look at); a visit whose claims were all rejected by a
	    person doesn't get a new one.
	Each bill records the claim it is in (Patient Claim Form on the bill)."""
	result = frappe._dict(created=0, updated=0, merged=0)
	for bills in _bills_by_visit(patient_ids).values():
		visit = bills[0]
		if visit.treatment_category in ADMISSION_TYPES and visit.visit_status == "Active":
			continue
		live = [b for b in bills if not b.fully_returned]
		claims = _claims_for_bills(bills)
		standing = [c for c in claims if c.approval_status != REJECTED]
		if any(c.approval_status == "Approved" for c in standing):
			continue
		if not standing:
			if claims or not live:
				continue
			prid = frappe.db.get_value("Patient Registration", {"patient_id": visit.patient_id})
			if not prid:
				continue  # registration not made yet: picked up on the next sync
			doc = frappe.new_doc("Patient Claim Form")
			doc.prid = prid
			doc.patient_id = visit.patient_id
			doc.organization = organization
			doc.name1 = frappe.db.get_value("Patient Registration", prid, "name1")
			doc.update(_visit_claim_values(live))
			doc.insert(ignore_permissions=True)
			keep = doc.name
			result.created += 1
		else:
			keep = standing[0].name
			others = [c for c in standing[1:] if c.approval_status in OPEN_CLAIM_STATUSES]
			for c in others:
				doc = frappe.get_doc("Patient Claim Form", c.name)
				if _save_with_note(
					doc,
					{"approval_status": (c.approval_status, REJECTED)},
					errors,
					reason=f"Reason: merged into {keep} — one claim per visit (visit {visit.visit_id})",
				):
					result.merged += 1
			doc = frappe.get_doc("Patient Claim Form", keep)
			if doc.approval_status not in OPEN_CLAIM_STATUSES:
				pass
			elif not live:
				if _save_with_note(
					doc,
					{"approval_status": (doc.approval_status, REJECTED)},
					errors,
					reason="Reason: every bill of this visit was returned in Odoo",
				):
					result.updated += 1
			else:
				values = _visit_claim_values(live)
				registration_name = frappe.db.get_value("Patient Registration", doc.prid, "name1")
				if registration_name:
					values["name1"] = registration_name
				diff = _changed_fields(doc, values)
				if diff and _save_with_note(
					doc,
					diff,
					errors,
					reason="One claim per visit: all bills of the visit" if others else None,
				):
					result.updated += 1
		for b in bills:
			if b.patient_claim_form != keep or not b.mapped:
				frappe.db.set_value(
					"Odoo Invoice Log",
					b.name,
					{"patient_claim_form": keep, "mapped_to_patient_claim_form": 1},
					update_modified=False,
				)
	return result


def _patients_to_resync(changes):
	"""Patients whose visit claims need making or updating this run: a bill
	not yet in a visit claim (new, or claimed one-per-bill before), or a
	bill / visit edited in the HMIS."""
	patients = set(
		frappe.db.sql_list(
			"""
			SELECT DISTINCT patient_id FROM `tabOdoo Invoice Log`
			WHERE IFNULL(patient_id, '') <> ''
				AND discount_method IS NOT NULL AND discount_method <> 'none'
				AND (IFNULL(mapped_to_patient_claim_form, 0) = 0 OR IFNULL(patient_claim_form, '') = '')
			"""
		)
	)
	if changes and changes.bills:
		patients.update(
			frappe.get_all(
				"Odoo Invoice Log", filters={"name": ["in", list(changes.bills)]}, pluck="patient_id"
			)
		)
	if changes and changes.visits:
		patients.update(
			frappe.get_all(
				"Bahmni Patient Visit Log", filters={"name": ["in", list(changes.visits)]}, pluck="patient_id"
			)
		)
	return {p for p in patients if p}


def _changed_fields(doc, values):
	"""{field: (old, new)} for values that differ from the document."""
	from nwp.nwp.doctype.hmis_sync_settings.hmis_sync_settings import _same_value

	def same(fieldtype, old, new):
		# A few amounts are stored as text (e.g. Other Donor Contribution):
		# "0" and 0.0 are the same amount.
		if isinstance(new, (int, float)) and not isinstance(new, bool):
			try:
				return frappe.utils.flt(old, 2) == frappe.utils.flt(new, 2)
			except Exception:
				return False
		return _same_value(fieldtype, old, new)

	diff = {}
	for field, new in values.items():
		df = doc.meta.get_field(field)
		if df and not same(df.fieldtype, doc.get(field), new):
			diff[field] = (doc.get(field), new)
	return diff


def _save_with_note(doc, diff, errors, reason=None):
	"""Saves the HMIS edit the normal way — so validation runs and, for a
	record already sent to central, the correction is sent again — and
	leaves a comment on the record listing exactly what changed. One record
	failing to save doesn't stop the others."""
	frappe.db.savepoint("hmis_edit")
	try:
		for field, (_old, new) in diff.items():
			doc.set(field, new)
		doc.flags.ignore_permissions = True
		doc.save()
		lines = [
			f"{doc.meta.get_label(f)}: {frappe.utils.escape_html(str(old if old not in (None, '') else '—'))}"
			f" → {frappe.utils.escape_html(str(new if new not in (None, '') else '—'))}"
			for f, (old, new) in diff.items()
		]
		if reason:
			lines.append(frappe.utils.escape_html(reason))
		doc.add_comment("Info", "Updated from the hospital's HMIS:<br>" + "<br>".join(lines))
		return True
	except Exception:
		frappe.db.rollback(save_point="hmis_edit")
		errors.append(f"{doc.doctype} {doc.name}: {frappe.get_traceback()}")
		return False


def _apply_hmis_edits_to_registrations(changes, errors):
	"""A patient's details edited in Bahmni (name, gender, address): their
	Patient Registration takes the new values. Age stays as recorded at
	registration — it changes every year on its own, so it isn't treated
	as an edit."""
	if not changes or not changes.patients:
		return 0
	from nwp.nwp.doctype.patient_registration.patient_registration import get_or_create_location

	updated = 0
	for patient_id in changes.patients:
		reg = frappe.db.get_value("Patient Registration", {"patient_id": patient_id})
		latest = frappe.db.get_value(
			"Bahmni Patient Visit Log",
			{"patient_id": patient_id},
			["patient_name", "gender", "district", "state"],
			order_by="modified desc",
			as_dict=True,
		)
		if not reg or not latest:
			continue
		values = {}
		if (latest.patient_name or "").strip():
			values["name1"] = latest.patient_name.strip()
		if _registration_gender(latest.gender):
			values["gender"] = _registration_gender(latest.gender)
		district, state = (latest.district or "").strip(), (latest.state or "").strip()
		if district and state:
			try:
				values["state"] = get_or_create_location("State List", state.title())
				values["district"] = get_or_create_location(
					"District List", district.title(), {"state": values["state"]}
				)
			except Exception:
				frappe.log_error(title="HMIS sync: state/district lookup failed for Patient Registration")
		doc = frappe.get_doc("Patient Registration", reg)
		diff = _changed_fields(doc, values)
		if diff and _save_with_note(doc, diff, errors):
			updated += 1
	return updated


def _link_claims_to_bills():
	"""Claims made before the sync filled Invoice number don't record which
	Odoo bill they came from. Link one only when exactly one mapped bill
	fits (same patient, bill date and total) and no other claim already
	has that bill — never guess between two. "0" means "not entered"."""
	rows = frappe.db.sql(
		"""
		SELECT pcf.name AS pcf_name, MIN(oi.name) AS bill, COUNT(*) AS n
		FROM `tabPatient Claim Form` pcf
		JOIN `tabOdoo Invoice Log` oi
			ON oi.patient_id = pcf.patient_id
			AND oi.invoice_date = pcf.invoice_date
			AND oi.total_bill = pcf.total_actual_final_bill_in_rs
			AND IFNULL(oi.mapped_to_patient_claim_form, 0) = 1
		WHERE IFNULL(pcf.invoice_number, '') IN ('', '0')
			AND NOT EXISTS (
				SELECT 1 FROM `tabPatient Claim Form` other WHERE other.invoice_number = oi.name
			)
		GROUP BY pcf.name
		HAVING n = 1
		""",
		as_dict=True,
	)
	for row in rows:
		frappe.db.set_value(
			"Patient Claim Form", row.pcf_name, "invoice_number", row.bill, update_modified=False
		)


def _backfill_patient_names():
	"""Registrations made before the sync fetched names get the name from
	their Bahmni visit — only where the name is still blank."""
	rows = frappe.db.sql(
		"""
		SELECT pr.name, MAX(v.patient_name) AS patient_name
		FROM `tabPatient Registration` pr
		JOIN `tabBahmni Patient Visit Log` v ON v.patient_id = pr.patient_id
		WHERE IFNULL(pr.name1, '') = '' AND IFNULL(v.patient_name, '') <> ''
		GROUP BY pr.name
		""",
		as_dict=True,
	)
	for row in rows:
		frappe.db.set_value("Patient Registration", row.name, "name1", row.patient_name)


def _backfill_claim_form_fields():
	"""Fields copied onto the Patient Claim Form when it's made can still be
	blank in Bahmni/Odoo at that moment and filled in later (e.g. a
	diagnosis added only at discharge), or come from fields the sync didn't
	fetch yet when the claim was made. This catches those up on every sync.
	It only ever fills a field that's still blank — never overwrites one
	that already has a value, whether set by us earlier or typed in by
	staff. Only claims linked to their Odoo bills are touched."""
	# Only fixed text goes into the query; values are passed as parameters.
	rows = frappe.db.sql(  # nosemgrep
		f"""
		SELECT pcf.name AS pcf_name, pcf.final_diagnosis, pcf.treating_doctor_name,
			pcf.name1, pcf.why_this_patient_is_eligible_for_subsidy_for_this_service AS eligibility,
			pcf.package_and_service, pcf.type_of_service, v.treatment_category,
			v.diagnosis AS visit_diagnosis, oi.doctor_name AS invoice_doctor_name,
			pr.name1 AS registration_name,
			IFNULL(NULLIF(v.registration_status, ''), oi.bahmni_registration_status) AS registration_status,
			oi.package_and_service AS bill_package
		FROM `tabPatient Claim Form` pcf
		-- the claim's bills (one claim per visit: linked from each bill)
		JOIN `tabOdoo Invoice Log` oi ON oi.patient_claim_form = pcf.name
		JOIN `tabBahmni Patient Visit Log` v ON {MATCH_CONDITION}
		LEFT JOIN `tabPatient Registration` pr ON pr.name = pcf.prid
		WHERE (
			(IFNULL(pcf.final_diagnosis, '') = '' AND IFNULL(v.diagnosis, '') != '')
			OR (IFNULL(pcf.treating_doctor_name, '') = '' AND IFNULL(oi.doctor_name, '') != '')
			OR (IFNULL(pcf.name1, '') = '' AND IFNULL(pr.name1, '') != '')
			OR (IFNULL(pcf.why_this_patient_is_eligible_for_subsidy_for_this_service, '') = ''
				AND IFNULL(NULLIF(v.registration_status, ''), IFNULL(oi.bahmni_registration_status, '')) != '')
			OR (IFNULL(pcf.package_and_service, '') = '' AND IFNULL(oi.package_and_service, '') != '')
			OR (IFNULL(pcf.type_of_service, '') = '' AND v.treatment_category IN %(visit_types)s)
		)
		""",
		{"visit_types": list(TYPE_OF_SERVICE_MAP)},
		as_dict=True,
	)

	blank = lambda v: not (v or "").strip()  # noqa: E731
	# A bill inside two visits (OPD + Day Care the same day): the claim's
	# own visit (IPD, then Day Care, then OPD) is applied last, so it wins.
	rows.sort(key=lambda r: -_VISIT_PRIORITY.get(r.treatment_category, 2))
	for row in rows:
		updates = {}
		if blank(row.final_diagnosis) and not blank(row.visit_diagnosis):
			updates["final_diagnosis"] = row.visit_diagnosis
		if blank(row.treating_doctor_name) and not blank(row.invoice_doctor_name):
			updates["treating_doctor_name"] = _get_or_create_doctor(row.invoice_doctor_name)
		if blank(row.name1) and not blank(row.registration_name):
			updates["name1"] = row.registration_name
		if blank(row.eligibility) and not blank(row.registration_status):
			updates["why_this_patient_is_eligible_for_subsidy_for_this_service"] = row.registration_status
		if blank(row.package_and_service) and not blank(row.bill_package):
			updates["package_and_service"] = row.bill_package
		if blank(row.type_of_service) and TYPE_OF_SERVICE_MAP.get(row.treatment_category):
			updates["type_of_service"] = TYPE_OF_SERVICE_MAP[row.treatment_category]
		if updates:
			frappe.db.set_value("Patient Claim Form", row.pcf_name, updates)


def map_synced_records(hospital_name, organization, changes=None):
	"""After each sync: new visits become registrations; each visit's
	discounted bills become one claim for the visit (made, merged or
	updated — see _sync_visit_claims); patient details edited in Bahmni go
	to their registration; then any still-blank claim fields are filled.
	Returns what was updated, and any record that couldn't be saved."""
	errors = []
	_map_visits_to_registration(hospital_name, organization)
	_link_claims_to_bills()
	claims = _sync_visit_claims(organization, _patients_to_resync(changes), errors)
	_backfill_patient_names()
	registrations_updated = _apply_hmis_edits_to_registrations(changes, errors)
	_backfill_claim_form_fields()
	return frappe._dict(
		claims_created=claims.created,
		claims_updated=claims.updated,
		registrations_updated=registrations_updated,
		claims_merged=claims.merged,
		errors=errors,
	)
