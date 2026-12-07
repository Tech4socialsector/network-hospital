import frappe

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

	matched_rows = frappe.db.sql(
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
			oi.mapped_to_patient_claim_form,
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

		orphan_rows = frappe.db.sql(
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
				oi.mapped_to_patient_claim_form,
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
	rows = _filter_status(all_rows, filters.get("status"))
	start = max(0, frappe.utils.cint(start))
	page_length = min(max(1, frappe.utils.cint(page_length) or 50), 500)
	tab_counts = {"": len(all_rows), **{tab: len(_filter_status(all_rows, tab)) for tab in STATUS_FILTERS}}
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
	("mapped_to_patient_claim_form", "Mapped To Claim Form"),
	("needs_manual_review", "Needs Manual Review"),
]

BOOL_FIELDS = {"mapped_to_patient_claim_form", "needs_manual_review", "fully_returned"}


@frappe.whitelist(methods=["POST"])
def export_xlsx(filters: dict | str | None = None):
	from frappe.desk.utils import provide_binary_file
	from frappe.utils.xlsxutils import make_xlsx

	_check_access()
	filters = _parse_filters(filters)
	rows = _filter_status(_query_rows(filters), filters.get("status"))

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
TYPE_OF_SERVICE_MAP = {"OPD": "Out Patient Service", "IPD": "In Patient Service"}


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


def _map_invoices_to_claim_form(organization):
	"""Only a clean visit+invoice match (the same MATCH_CONDITION the report
	uses) gets a claim — a row still needing manual review is left alone
	until the underlying data issue is resolved and a later sync produces a
	real match."""
	unmapped = frappe.db.sql(
		f"""
		SELECT {CLAIM_SOURCE_COLUMNS}
		FROM `tabOdoo Invoice Log` oi
		JOIN `tabBahmni Patient Visit Log` v ON {MATCH_CONDITION}
		WHERE IFNULL(oi.mapped_to_patient_claim_form, 0) = 0
			-- the whole bill was returned in Odoo: nothing to claim
			AND IFNULL(oi.fully_returned, 0) = 0
		""",
		as_dict=True,
	)

	for row in _one_row_per_bill(unmapped):
		prid = frappe.db.get_value("Patient Registration", {"patient_id": row.patient_id})
		if not prid:
			# Registration for this patient hasn't landed yet (shouldn't
			# normally happen, since visits are mapped first) — picked up
			# automatically on the next sync once it has.
			continue

		doc = frappe.new_doc("Patient Claim Form")
		doc.prid = prid
		doc.patient_id = row.patient_id
		doc.organization = organization
		doc.name1 = frappe.db.get_value("Patient Registration", prid, "name1")
		doc.update(_claim_values_from_hmis(row))
		doc.insert(ignore_permissions=True)

		frappe.db.set_value("Odoo Invoice Log", row.name, "mapped_to_patient_claim_form", 1)


# A claim still open for a decision — the only kind a duplicate may be
# rejected from. An Approved claim is never changed here.
OPEN_CLAIM_STATUSES = ("Pending for approval", "Sent back for revision")


def _reject_duplicate_claims(errors):
	"""Claims made before one bill could only make one claim: a bill inside
	two visits (e.g. OPD and Day Care the same day) made a claim for each.
	For every HMIS bill with more than one claim still standing, keep the
	one made from the visit the bill now belongs to (or the one already
	Approved) and set the others to Rejected with a note — never deleted.
	Runs on every sync, so it does nothing once they are cleaned up."""
	bills = frappe.db.sql_list(
		"""
		SELECT invoice_number FROM `tabPatient Claim Form`
		WHERE IFNULL(invoice_number, '') NOT IN ('', '0') AND IFNULL(approval_status, '') <> %(rejected)s
		GROUP BY invoice_number HAVING COUNT(*) > 1
		""",
		{"rejected": REJECTED},
	)
	if not bills:
		return 0
	# Only bills from the HMIS sync; a hand-typed number used twice is
	# left for people to sort out (the "Same bill used twice" check).
	visit_for_bill = {
		r.name: r
		for r in _one_row_per_bill(
			frappe.db.sql(
				f"""
				SELECT {CLAIM_SOURCE_COLUMNS}
				FROM `tabOdoo Invoice Log` oi
				JOIN `tabBahmni Patient Visit Log` v ON {MATCH_CONDITION}
				WHERE oi.name IN %(bills)s
				""",
				{"bills": bills},
				as_dict=True,
			)
		)
	}
	rejected = 0
	for bill, visit in visit_for_bill.items():
		claims = frappe.get_all(
			"Patient Claim Form",
			filters={"invoice_number": bill, "approval_status": ["!=", REJECTED]},
			fields=["name", "approval_status", "type_of_service", "date_of_visit", "creation"],
			order_by="creation asc",
		)
		if sum(c.approval_status == "Approved" for c in claims) > 1:
			continue  # two already approved: a person has to decide
		service = TYPE_OF_SERVICE_MAP.get(visit.treatment_category)

		def preference(c):
			from_this_visit = (
				str(c.date_of_visit) == str(visit.date_of_visit) and c.type_of_service == service
			)
			return (c.approval_status != "Approved", not from_this_visit, c.creation)

		keep = min(claims, key=preference)
		for c in claims:
			if c.name == keep.name or c.approval_status not in OPEN_CLAIM_STATUSES:
				continue
			doc = frappe.get_doc("Patient Claim Form", c.name)
			if _save_with_note(
				doc,
				{"approval_status": (c.approval_status, REJECTED)},
				errors,
				reason=f"Reason: duplicate — bill {bill} is already claimed in {keep.name}",
			):
				rejected += 1
	return rejected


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


def _apply_hmis_edits_to_claims(changes, errors):
	"""A visit or bill edited in the HMIS during this run: every claim made
	from it takes the new values — whatever its approval status. An approved
	claim that was already sent to central is sent again with the change."""
	if not changes or not (changes.bills or changes.visits):
		return 0
	rows = frappe.db.sql(
		f"""
		SELECT pcf.name AS pcf_name, pr.name1 AS registration_name, {CLAIM_SOURCE_COLUMNS}
		FROM `tabPatient Claim Form` pcf
		JOIN `tabOdoo Invoice Log` oi ON oi.name = pcf.invoice_number
		JOIN `tabBahmni Patient Visit Log` v ON {MATCH_CONDITION}
		LEFT JOIN `tabPatient Registration` pr ON pr.name = pcf.prid
		WHERE (oi.name IN %(bills)s OR v.name IN %(visits)s)
			-- a claim rejected as a duplicate of another claim on the same bill
			AND NOT (
				pcf.approval_status = 'Rejected'
				AND EXISTS (
					SELECT 1 FROM `tabPatient Claim Form` other
					WHERE other.invoice_number = pcf.invoice_number AND other.name <> pcf.name
						AND IFNULL(other.approval_status, '') <> 'Rejected'
				)
			)
		""",
		{"bills": list(changes.bills) or [""], "visits": list(changes.visits) or [""]},
		as_dict=True,
	)
	updated = 0
	for row in _one_row_per_bill(rows, key="pcf_name"):
		doc = frappe.get_doc("Patient Claim Form", row.pcf_name)
		if row.fully_returned:
			# The whole bill was returned in Odoo: the claim is kept, with
			# its amounts as they were, but Rejected — never deleted.
			if doc.approval_status != REJECTED and _save_with_note(
				doc,
				{"approval_status": (doc.approval_status, REJECTED)},
				errors,
				reason=f"Reason: the whole bill was returned in Odoo ({(row.return_reference or '').strip()})",
			):
				updated += 1
			continue
		values = _claim_values_from_hmis(row)
		if row.registration_name:
			values["name1"] = row.registration_name
		diff = _changed_fields(doc, values)
		if diff and _save_with_note(doc, diff, errors):
			updated += 1
	return updated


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


def _refresh_claims_from_replaced_bill_only_visits():
	"""A claim made from a Bill Only visit (diagnosis "Pharmacy") whose bill
	now matches a real Bahmni visit — the real visit arrived after the claim
	was made — takes its visit details from the real visit instead. Only
	while the claim is still Pending for approval; an approved claim is
	never changed here."""
	rows = frappe.db.sql(
		f"""
		SELECT pcf.name AS pcf_name, v.treatment_category, v.date_of_visit, v.date_of_discharge,
			v.diagnosis, v.registration_status
		FROM `tabPatient Claim Form` pcf
		JOIN `tabOdoo Invoice Log` oi ON oi.name = pcf.invoice_number
		JOIN `tabBahmni Patient Visit Log` v ON {MATCH_CONDITION}
		WHERE pcf.final_diagnosis = %(pharmacy)s
			AND pcf.approval_status = 'Pending for approval'
			AND IFNULL(v.source, 'Bahmni') <> 'Bill Only'
		""",
		{"pharmacy": "Pharmacy"},
		as_dict=True,
	)
	for row in rows:
		updates = {
			"date_of_visit": row.date_of_visit,
			"date_of_discharge": row.date_of_discharge,
			"final_diagnosis": row.diagnosis,
		}
		if TYPE_OF_SERVICE_MAP.get(row.treatment_category):
			updates["type_of_service"] = TYPE_OF_SERVICE_MAP[row.treatment_category]
		if row.registration_status:
			updates["why_this_patient_is_eligible_for_subsidy_for_this_service"] = row.registration_status
		frappe.db.set_value("Patient Claim Form", row.pcf_name, updates)
	return len(rows)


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
	staff. Only claims linked to their Odoo bill are touched."""
	rows = frappe.db.sql(
		f"""
		SELECT pcf.name AS pcf_name, pcf.final_diagnosis, pcf.treating_doctor_name,
			pcf.name1, pcf.why_this_patient_is_eligible_for_subsidy_for_this_service AS eligibility,
			pcf.package_and_service,
			v.diagnosis AS visit_diagnosis, oi.doctor_name AS invoice_doctor_name,
			pr.name1 AS registration_name,
			IFNULL(NULLIF(v.registration_status, ''), oi.bahmni_registration_status) AS registration_status,
			oi.package_and_service AS bill_package
		FROM `tabPatient Claim Form` pcf
		JOIN `tabOdoo Invoice Log` oi ON oi.name = pcf.invoice_number
		JOIN `tabBahmni Patient Visit Log` v ON {MATCH_CONDITION}
		LEFT JOIN `tabPatient Registration` pr ON pr.name = pcf.prid
		WHERE (
			(IFNULL(pcf.final_diagnosis, '') = '' AND IFNULL(v.diagnosis, '') != '')
			OR (IFNULL(pcf.treating_doctor_name, '') = '' AND IFNULL(oi.doctor_name, '') != '')
			OR (IFNULL(pcf.name1, '') = '' AND IFNULL(pr.name1, '') != '')
			OR (IFNULL(pcf.why_this_patient_is_eligible_for_subsidy_for_this_service, '') = ''
				AND IFNULL(NULLIF(v.registration_status, ''), IFNULL(oi.bahmni_registration_status, '')) != '')
			OR (IFNULL(pcf.package_and_service, '') = '' AND IFNULL(oi.package_and_service, '') != '')
		)
		""",
		as_dict=True,
	)

	blank = lambda v: not (v or "").strip()  # noqa: E731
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
		if updates:
			frappe.db.set_value("Patient Claim Form", row.pcf_name, updates)


def map_synced_records(hospital_name, organization, changes=None):
	"""After each sync: new visits/bills become registrations and claims,
	then whatever was edited in the HMIS this run is carried into the
	registrations and claims made from it, then any still-blank fields are
	filled. Returns what was updated, and any record that couldn't be saved."""
	errors = []
	_map_visits_to_registration(hospital_name, organization)
	_map_invoices_to_claim_form(organization)
	_link_claims_to_bills()
	duplicates_rejected = _reject_duplicate_claims(errors)
	_refresh_claims_from_replaced_bill_only_visits()
	_backfill_patient_names()
	registrations_updated = _apply_hmis_edits_to_registrations(changes, errors)
	claims_updated = _apply_hmis_edits_to_claims(changes, errors)
	_backfill_claim_form_fields()
	return frappe._dict(
		claims_updated=claims_updated,
		registrations_updated=registrations_updated,
		duplicates_rejected=duplicates_rejected,
		errors=errors,
	)
