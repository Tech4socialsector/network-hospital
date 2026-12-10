import re

import frappe
from frappe.query_builder.functions import Count
from frappe.utils import cint, flt, get_first_day, now_datetime

from nwp.nwp.doctype.org_sync_settings.org_sync_settings import (
	AMOUNT_SQL,
	CLAIM_FIELDS,
	CLAIM_FILE_FIELDS,
	REGISTRATION_FIELDS,
	STATUS_DOCTYPES,
	excluded_claim_field_names,
	excluded_registration_field_names,
)

# Reference_doctype -> the short label used everywhere else on this page.
STATUS_TYPE_LABEL = {
	"Patient Registration": "Registration",
	"Patient Claim Form": "Claim Form",
	"Network Hospital Budget": "Budget",
	"Budget Disbursement": "Disbursement",
}

MAX_ROWS = 2000
# Label, which field on that doctype holds the organization (Network
# Hospital Budget calls it "organization_name" — fetched from its hospital —
# everything else calls it "organization"), which field holds the hospital
# (Patient Claim Form's is oddly named "organization_copy" despite actually
# holding the hospital, fetched from its registration), and which group it
# belongs to on the page. Patient and financial records are split into
# their own stat cards and their own table, each with its own MAX_ROWS cap —
# Budget and Disbursement are low-volume and were getting crowded out of a
# single combined, capped list by thousands of claims and registrations.
DOCTYPES = (
	("Patient Registration", "Registration", "organization", "hospital_name", "patient"),
	("Patient Claim Form", "Claim Form", "organization", "organization_copy", "patient"),
	("Network Hospital Budget", "Budget", "organization_name", "hospital_name", "financial"),
	("Budget Disbursement", "Disbursement", "organization", "hospital_name", "financial"),
)


@frappe.whitelist(methods=["GET"])
def get_org_amounts(organization: str) -> dict:
	"""Central-side money for one partner organization, split the same
	way as its record counts:
	  reported — what the organization's own site reported per status
	             (sent / pending / failed / total), added up the same way
	             as its own APF Hospital Programme Dashboard;
	  deleted  — the amounts of records central removed because the
	             organization deleted them (saved on Central Sync Deletion
	             Log at that moment); "unknown" counts deletions logged
	             before the full split was saved;
	  org_names — the Organization Name(s) on this partner's claims, so
	             the page can match data quality flags, which carry that
	             name rather than the partner's."""
	frappe.has_permission("Org Sync Status Summary", "read", throw=True)
	reported = {}
	for row in frappe.get_all(
		"Org Sync Status Summary",
		filters={"organization": organization},
		fields=["reference_doctype", "amounts"],
	):
		label = STATUS_TYPE_LABEL.get(row.reference_doctype)
		if label and row.amounts:
			reported[label] = frappe.parse_json(row.amounts)

	# Older deletions saved only one amount (deleted_amount): the NWP
	# contribution for a claim, the budget or the disbursed amount. That
	# one is still counted; the rest of their split is "unknown".
	main_key = {
		"Patient Claim Form": "nwp",
		"Network Hospital Budget": "approved",
		"Budget Disbursement": "disbursed",
	}
	deleted = {}
	unknown = 0
	for log in frappe.get_all(
		"Central Sync Deletion Log",
		filters={"organization": organization, "reference_doctype": ["in", list(AMOUNT_SQL)]},
		fields=["reference_doctype", "deleted_amounts", "deleted_amount", "amounts_recorded"],
	):
		label = STATUS_TYPE_LABEL[log.reference_doctype]
		bucket = deleted.setdefault(label, {})
		if log.deleted_amounts:
			parts = frappe.parse_json(log.deleted_amounts)
		else:
			unknown += 1
			parts = {main_key[log.reference_doctype]: log.deleted_amount} if log.amounts_recorded else {}
		for key, value in parts.items():
			bucket[key] = bucket.get(key, 0) + flt(value)

	org_names = frappe.get_all(
		"Patient Claim Form",
		filters={"source_org": organization, "organization": ["is", "set"]},
		distinct=True,
		pluck="organization",
	)
	return {"reported": reported, "deleted": deleted, "unknown": unknown, "org_names": org_names}


PATIENT_CLAIM_FIELDS = [
	"name",
	"date_of_visit",
	"date_of_discharge",
	"type_of_service",
	"treatment_category",
	"final_diagnosis",
	"invoice_number",
	"invoice_date",
	"approval_status",
	"does_it_require_apf_contribution",
	"total_actual_final_bill_in_rs",
	"existing_hospital_contribution",
	"additional_hospital_contribution",
	"patient_contribution_yes",
	"other_donor_contribution",
	"apf_contribution",
	"upload_final_bill",
	"name1",
	"gender",
	"age",
	"organization",
]


@frappe.whitelist(methods=["GET"])
def get_patient_claims(organization: str, hospital: str, patient_id: str) -> dict:
	"""Every claim of one patient (Patient ID at one hospital) collected
	from one partner organization, newest first, plus the data quality
	flags raised on that patient — for the patient page."""
	frappe.has_permission("Patient Claim Form", "read", throw=True)
	claims = frappe.get_list(
		"Patient Claim Form",
		filters={"source_org": organization, "organization_copy": hospital, "patient_id": patient_id},
		fields=PATIENT_CLAIM_FIELDS,
		order_by="date_of_visit desc, creation desc",
		limit_page_length=MAX_ROWS,
	)
	flags = []
	if frappe.has_permission("Claim Quality Flag", "read"):
		flags = frappe.get_list(
			"Claim Quality Flag",
			filters={"hospital": hospital, "patient_id": patient_id},
			fields=["name", "check_type", "status", "detail", "claims_involved", "invoice_number"],
			order_by="flagged_at desc",
			limit_page_length=200,
		)
	return {"claims": claims, "flags": flags}


# How a hospital's claim list can be ordered (fixed strings, never taken
# from the request) — "nwp" also keeps only claims with an NWP contribution.
CLAIM_LIST_ORDER = {
	"claims": "date_of_visit DESC, name DESC",
	"bill": "IFNULL(total_actual_final_bill_in_rs, 0) DESC, name DESC",
	"nwp": "IFNULL(apf_contribution, 0) DESC, name DESC",
}
CLAIM_LIST_MAX_PAGE = 500


@frappe.whitelist(methods=["GET"])
def get_hospital_claims(
	organization: str,
	mode: str = "claims",
	search: str | None = None,
	start: int = 0,
	page_length: int = 50,
) -> dict:
	"""One page of the claims collected from one partner organization —
	newest first, highest bill first, or (nwp) only the claims NWP pays
	for, highest first — with the count and totals of the whole list."""
	frappe.has_permission("Patient Claim Form", "read", throw=True)
	order_by = CLAIM_LIST_ORDER.get(mode)
	if not order_by:
		frappe.throw(frappe._("Unknown list."))
	conditions = ["source_org = %(organization)s"]
	values = {
		"organization": organization,
		"start": max(cint(start), 0),
		"limit": min(max(cint(page_length), 1), CLAIM_LIST_MAX_PAGE),
	}
	if mode == "nwp":
		conditions.append("IFNULL(apf_contribution, 0) > 0")
	elif mode == "bill":
		conditions.append("IFNULL(total_actual_final_bill_in_rs, 0) > 0")
	if search and search.strip():  # patient name / ID, claim or invoice number
		term = search.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
		values["search"] = f"%{term}%"
		conditions.append(
			"(patient_id LIKE %(search)s OR name1 LIKE %(search)s"
			" OR name LIKE %(search)s OR invoice_number LIKE %(search)s)"
		)
	where = " AND ".join(conditions)
	# Safe: where/order_by are built only from fixed strings above
	rows = frappe.db.sql(  # nosemgrep
		f"""
		SELECT name, patient_id, name1 AS patient_name, organization_copy AS hospital,
		       date_of_visit, type_of_service, invoice_number, approval_status,
		       total_actual_final_bill_in_rs AS bill, apf_contribution AS nwp
		FROM `tabPatient Claim Form`
		WHERE {where}
		ORDER BY {order_by}
		LIMIT %(start)s, %(limit)s
		""",
		values,
		as_dict=True,
	)
	# Safe: same fixed strings as above
	totals = frappe.db.sql(  # nosemgrep
		f"""
		SELECT COUNT(*) AS total, SUM(IFNULL(total_actual_final_bill_in_rs, 0)) AS bill,
		       SUM(IFNULL(apf_contribution, 0)) AS nwp,
		       SUM(IFNULL(total_actual_final_bill_in_rs, 0) > 0) AS bill_claims,
		       SUM(IFNULL(apf_contribution, 0) > 0) AS nwp_claims
		FROM `tabPatient Claim Form` WHERE {where}
		""",
		values,
		as_dict=True,
	)[0]
	return {
		"rows": rows,
		"total": cint(totals.total),
		"bill": flt(totals.bill),
		"nwp": flt(totals.nwp),
		"bill_claims": cint(totals.bill_claims),
		"nwp_claims": cint(totals.nwp_claims),
	}


@frappe.whitelist()
def get_page_context():
	"""Central never pushes to itself, so pushed_to_central stays 0 on
	every record it receives — the outbound push status view (this page's
	default) would show everything stuck as "Pending" forever there. The
	one site flagged as central instead gets the inbound view: how much
	has been received, broken down by partner organization."""
	values = frappe.db.get_singles_dict("Org Sync Settings")
	return {
		# Singles come back as strings ("0"/"1"), so cint, never bool().
		"is_central": bool(cint(values.get("is_central_site"))),
		# Central collects this site's data on central's own schedule, so
		# the only fact for the page's status banner is whether it's allowed.
		"sync_enabled": bool(cint(values.get("enable_sync"))),
	}


@frappe.whitelist()
def get_central_summary():
	"""Central-side volume awareness — total records held, with no
	sent/pending/failed framing since that only describes an outbound push,
	which central never does."""
	counts = {}
	for doctype, label, _org_field, _hospital_field, _group in DOCTYPES:
		counts[label] = {
			"total": frappe.db.count(doctype),
			"this_month": frappe.db.count(doctype, {"creation": [">=", get_first_day(now_datetime())]}),
		}

	return {"counts": counts}


@frappe.whitelist()
def get_central_records(filters=None):
	"""Central-side record list — what's been received, from which
	organization, and when, so someone on the central site can review
	intake for a specific period or partner and open any record directly.
	An optional reference_doctype filter supports the stat-card drill-down
	popup (one specific type only, capped small); left out, every type
	comes back up to MAX_ROWS, which is what CSV export uses."""
	filters = frappe.parse_json(filters) if isinstance(filters, str) else (filters or {})
	organization = (filters.get("organization") or "").strip()
	hospital = (filters.get("hospital") or "").strip()
	from_date = (filters.get("from_date") or "").strip()
	to_date = (filters.get("to_date") or "").strip()
	reference_doctype = (filters.get("reference_doctype") or "").strip()
	limit = cint(filters.get("limit")) or MAX_ROWS

	rows = []
	for doctype, label, org_field, hospital_field, _group in DOCTYPES:
		if reference_doctype and doctype != reference_doctype:
			continue
		doc_filters = []
		if organization:
			doc_filters.append([org_field, "=", organization])
		if hospital:
			doc_filters.append([hospital_field, "=", hospital])
		if from_date:
			doc_filters.append(["creation", ">=", from_date])
		if to_date:
			doc_filters.append(["creation", "<=", f"{to_date} 23:59:59"])

		docs = frappe.get_all(
			doctype,
			filters=doc_filters,
			fields=["name", f"{org_field} as organization", f"{hospital_field} as hospital", "creation"],
			order_by="creation desc",
			limit_page_length=limit,
		)
		for d in docs:
			rows.append(
				{
					"record": d.name,
					"doctype": doctype,
					"type": label,
					"organization": d.organization,
					"hospital": d.hospital,
					"received_at": d.creation,
				}
			)

	rows.sort(key=lambda r: str(r["received_at"]), reverse=True)
	return rows[:MAX_ROWS]


READY_REASON = "Ready — will be sent at the next scheduled sync"
AWAITING_REASON = {
	"Patient Claim Form": "Not approved yet — claims are sent only after approval",
	"Patient Registration": "No approved claim yet — a registration is sent together with its first approved claim",
}


def _approved_prids():
	"""Registrations the push job will pick up: those with an approved
	claim. The push only sends a registration alongside such a claim."""
	return {
		p
		for p in frappe.get_all("Patient Claim Form", filters={"approval_status": "Approved"}, pluck="prid")
		if p
	}


def _waiting_group(doctype, row, approved_prids):
	"""'ready' if the next sync will send this (not yet sent, no error)
	record, 'awaiting' if it is held back until a claim is approved —
	the same rules the push job itself applies."""
	if doctype == "Patient Claim Form":
		return "ready" if row.get("approval_status") == "Approved" else "awaiting"
	if doctype == "Patient Registration":
		return "ready" if row.get("name") in approved_prids else "awaiting"
	return "ready"


def _reason(doctype, row, approved_prids):
	"""Why a record has not been sent: its own push error if it failed,
	otherwise whether it is ready or held back (and by what)."""
	if row.get("central_push_error"):
		return row["central_push_error"][:500]
	if _waiting_group(doctype, row, approved_prids) == "ready":
		return READY_REASON
	return AWAITING_REASON.get(doctype, READY_REASON)


@frappe.whitelist()
def get_status(filters=None):
	"""Org-side: every individual record of this site's own data, its
	status, and — for anything not Sent — why, using the same
	_reason logic as the pending/failed drill-downs elsewhere
	on this page, so there's never a record shown as Pending/Failed with
	no explanation attached. An optional reference_doctype filter narrows
	this to exactly one record type (used by the per-card drill-down);
	left out, every type in `group` (or all of them) comes back."""
	filters = frappe.parse_json(filters) if isinstance(filters, str) else (filters or {})
	status = (filters.get("status") or "").strip()
	from_date = (filters.get("from_date") or "").strip()
	to_date = (filters.get("to_date") or "").strip()
	group = (filters.get("group") or "").strip()
	reference_doctype = (filters.get("reference_doctype") or "").strip()

	rows = []
	for doctype, label, _org_field, _hospital_field, doc_group in DOCTYPES:
		if group and group != doc_group:
			continue
		if reference_doctype and doctype != reference_doctype:
			continue
		fields = ["name", "pushed_to_central", "central_push_error", "central_pushed_at", "modified"]
		if doctype == "Patient Claim Form":
			fields.append("approval_status")
		# Filter by status in the query itself, so the MAX_ROWS cap applies
		# to matching records only (filtering afterwards could drop them).
		status_filters = {
			"Sent": [["pushed_to_central", "=", 1]],
			"Failed": [["pushed_to_central", "=", 0], ["central_push_error", "is", "set"]],
			"Pending": [["pushed_to_central", "=", 0], ["central_push_error", "is", "not set"]],
		}.get(status, [])
		docs = frappe.get_all(
			doctype,
			filters=status_filters,
			fields=fields,
			order_by="modified desc",
			limit_page_length=MAX_ROWS,
		)
		approved = _approved_prids() if doctype == "Patient Registration" else set()
		for d in docs:
			if d.pushed_to_central:
				row_status = "Sent"
			elif d.central_push_error:
				row_status = "Failed"
			else:
				row_status = "Pending"

			if status and status != row_status:
				continue

			# A date range is about reviewing what was actually sent in that
			# window, so it's checked against when the record was pushed, not
			# when it was last edited — a record never pushed has no
			# pushed_at at all and is naturally excluded once a range is set.
			if from_date or to_date:
				if not d.central_pushed_at:
					continue
				pushed_date = str(d.central_pushed_at)[:10]
				if from_date and pushed_date < from_date:
					continue
				if to_date and pushed_date > to_date:
					continue

			rows.append(
				{
					"record": d.name,
					"doctype": doctype,
					"type": label,
					"status": row_status,
					"error": d.central_push_error,
					"reason": "" if row_status == "Sent" else _reason(doctype, d, approved),
					"pushed_at": d.central_pushed_at,
					"modified": d.modified,
				}
			)

	rows.sort(key=lambda r: str(r["modified"]), reverse=True)
	return rows[:MAX_ROWS]


@frappe.whitelist()
def get_summary():
	"""Volume-level awareness, not just a per-record table — how much has
	actually gone to central, broken down by status and by month, so an
	organization can sense the scale without counting rows themselves."""
	counts = {}
	approved = _approved_prids()
	for doctype, label, _org_field, _hospital_field, group in DOCTYPES:
		total = frappe.db.count(doctype)
		sent = frappe.db.count(doctype, {"pushed_to_central": 1})
		failed = frappe.db.count(doctype, {"pushed_to_central": 0, "central_push_error": ["is", "set"]})
		this_month = frappe.db.count(
			doctype, {"pushed_to_central": 1, "central_pushed_at": [">=", get_first_day(now_datetime())]}
		)
		pending = total - sent - failed
		# Waiting = ready (the next sync sends it) + awaiting (held back
		# until a claim is approved), using the push job's own rules.
		waiting = {"pushed_to_central": 0, "central_push_error": ["is", "not set"]}
		if doctype == "Patient Claim Form":
			ready = frappe.db.count(doctype, {**waiting, "approval_status": "Approved"})
		elif doctype == "Patient Registration":
			ready = frappe.db.count(doctype, {**waiting, "name": ["in", list(approved)]}) if approved else 0
		else:
			ready = pending
		counts[label] = {
			"total": total,
			"sent": sent,
			"failed": failed,
			"pending": pending,
			"ready": ready,
			"awaiting": pending - ready,
			"this_month": this_month,
			"group": group,
		}

	return {"counts": counts}


@frappe.whitelist()
def get_deletion_summary():
	"""Org-side: this site's own outbound deletion queue (Org Sync
	Deletion) — how many records deleted here after they'd already synced
	have been told to central, and how many are still stuck."""
	total = frappe.db.count("Org Sync Deletion")
	sent = frappe.db.count("Org Sync Deletion", {"sent_to_central": 1})
	failed = frappe.db.count(
		"Org Sync Deletion", {"sent_to_central": 0, "central_delete_error": ["is", "set"]}
	)
	return {"total": total, "sent": sent, "pending": total - sent - failed, "failed": failed}


@frappe.whitelist()
def get_deletions(filters: str | dict | None = None):
	"""Org-side: the record-by-record view behind get_deletion_summary."""
	filters = frappe.parse_json(filters) if isinstance(filters, str) else (filters or {})
	status = (filters.get("status") or "").strip()

	rows = frappe.get_all(
		"Org Sync Deletion",
		fields=[
			"reference_doctype",
			"record_name",
			"sent_to_central",
			"central_delete_error",
			"creation",
			"owner",
		],
		order_by="creation desc",
		limit_page_length=MAX_ROWS,
	)
	out = []
	for d in rows:
		if d.sent_to_central:
			row_status = "Sent"
		elif d.central_delete_error:
			row_status = "Failed"
		else:
			row_status = "Pending"
		if status and status != row_status:
			continue
		out.append(
			{
				"record": d.record_name,
				"type": STATUS_TYPE_LABEL.get(d.reference_doctype, d.reference_doctype),
				"status": row_status,
				"error": d.central_delete_error,
				"deleted_on": d.creation,
				# The deletion row is created by whoever deleted the record.
				"deleted_by": frappe.utils.get_fullname(d.owner),
			}
		)
	return out


@frappe.whitelist()
def get_pending_failed_detail(reference_doctype: str, status: str, waiting: str | None = None):
	"""Org-side popup drill-down: which specific records (of this site's
	own data) are Pending or Failed, and why — live, straight from the
	real doctype, since this is the organization's own data, not a
	snapshot someone has to report. For Pending, `waiting` narrows it to
	"ready" (the next sync sends it) or "awaiting" (held for approval)."""
	if reference_doctype not in STATUS_DOCTYPES or status not in ("Pending", "Failed"):
		return []
	fields = ["name", "central_push_error"]
	if reference_doctype == "Patient Claim Form":
		fields.append("approval_status")

	filters = [
		["pushed_to_central", "=", 0],
		["central_push_error", "is", "set" if status == "Failed" else "not set"],
	]
	approved = _approved_prids() if reference_doctype == "Patient Registration" else set()
	if status == "Pending" and waiting in ("ready", "awaiting"):
		if reference_doctype == "Patient Claim Form":
			filters.append(["approval_status", "=" if waiting == "ready" else "!=", "Approved"])
		elif reference_doctype == "Patient Registration":
			if approved:
				filters.append(["name", "in" if waiting == "ready" else "not in", list(approved)])
			elif waiting == "ready":
				return []
		elif waiting == "awaiting":
			return []

	rows = frappe.get_all(
		reference_doctype,
		filters=filters,
		fields=fields,
		order_by="modified desc",
		limit_page_length=MAX_ROWS,
	)
	return [
		{
			"record": row.name,
			"status": status,
			"waiting": "" if status == "Failed" else _waiting_group(reference_doctype, row, approved),
			"reason": _reason(reference_doctype, row, approved),
		}
		for row in rows
	]


@frappe.whitelist()
def get_central_deletion_summary():
	"""Central-side: records removed here because an organization deleted
	its own copy after it had already synced."""
	total = frappe.db.count("Central Sync Deletion Log")
	this_month = frappe.db.count(
		"Central Sync Deletion Log", {"deleted_at": [">=", get_first_day(now_datetime())]}
	)
	return {"total": total, "this_month": this_month}


@frappe.whitelist()
def get_central_deletions(filters: str | dict | None = None):
	filters = frappe.parse_json(filters) if isinstance(filters, str) else (filters or {})
	organization = (filters.get("organization") or "").strip()
	reference_doctype = (filters.get("reference_doctype") or "").strip()

	doc_filters = {}
	if organization:
		doc_filters["organization"] = organization
	if reference_doctype:
		doc_filters["reference_doctype"] = reference_doctype

	rows = frappe.get_all(
		"Central Sync Deletion Log",
		filters=doc_filters,
		fields=[
			"reference_doctype",
			"organization",
			"record_name",
			"deleted_at",
			"deleted_by",
			"deleted_amount",
			"deleted_bill_amount",
			"amounts_recorded",
		],
		order_by="deleted_at desc",
		limit_page_length=MAX_ROWS,
	)
	return [
		{
			"record": d.record_name,
			"type": STATUS_TYPE_LABEL.get(d.reference_doctype, d.reference_doctype),
			"organization": d.organization,
			"deleted_at": d.deleted_at,
			"deleted_by": d.deleted_by or "",
			# None when the deletion was logged before amounts were saved.
			"amount": flt(d.deleted_amount) if d.amounts_recorded else None,
			"bill": flt(d.deleted_bill_amount) if d.amounts_recorded else None,
		}
		for d in rows
	]


def _reason_rollups(organization=None):
	"""A short 'Nx reason' line per (organization, doctype) for the partner
	organization view — the most common reason plus how many others. One
	GROUP BY query for every organization at once (not one query per row),
	so the page stays quick with hundreds of organizations. The full
	per-record list is still available via get_org_status_detail."""
	table = frappe.qb.DocType("Org Sync Status Detail")
	query = (
		frappe.qb.from_(table)
		.select(table.organization, table.reference_doctype, table.reason, Count("*").as_("n"))
		.groupby(table.organization, table.reference_doctype, table.reason)
	)
	if organization:
		query = query.where(table.organization == organization)
	grouped = {}
	for r in query.run(as_dict=True):
		grouped.setdefault((r.organization, r.reference_doctype), []).append(
			(r.reason or "No reason given", r.n)
		)
	out = {}
	for key, reasons in grouped.items():
		top_reason, top_count = max(reasons, key=lambda kv: kv[1])
		suffix = f" (+{len(reasons) - 1} more)" if len(reasons) > 1 else ""
		out[key] = f"{top_count}× {top_reason}{suffix}"  # noqa: RUF001
	return out


@frappe.whitelist()
def get_org_status_summary(filters=None):
	"""Central-side: what each organization's own site holds, as that site
	itself last reported it (Org Sync Status Summary) — not inferred from
	what's arrived, since central never sees what never arrived."""
	filters = frappe.parse_json(filters) if isinstance(filters, str) else (filters or {})
	organization = (filters.get("organization") or "").strip()

	doc_filters = {}
	if organization:
		doc_filters["organization"] = organization

	rows = frappe.get_all(
		"Org Sync Status Summary",
		filters=doc_filters,
		fields=["organization", "reference_doctype", "total", "sent", "pending", "failed", "reported_at"],
		order_by="organization asc, reference_doctype asc",
	)

	# How many of each organization+type were deleted after they'd already
	# synced — folded in here so the Partner Organizations table can show
	# the complete picture (real total / shared / pending / failed /
	# deleted) in one row, instead of a separate table someone has to
	# cross-reference by organization themselves.
	deletion_counts = {
		(d.organization, d.reference_doctype): d.count
		for d in frappe.get_all(
			"Central Sync Deletion Log",
			filters=doc_filters,
			fields=["organization", "reference_doctype", {"COUNT": "name", "as": "count"}],
			group_by="organization, reference_doctype",
		)
	}

	reasons = _reason_rollups(organization)
	return [
		{
			"organization": r.organization,
			"type": STATUS_TYPE_LABEL.get(r.reference_doctype, r.reference_doctype),
			"reference_doctype": r.reference_doctype,
			"total": r.total,
			"sent": r.sent,
			"pending": r.pending,
			"failed": r.failed,
			"deleted": deletion_counts.get((r.organization, r.reference_doctype), 0),
			"reported_at": r.reported_at,
			"reason": reasons.get((r.organization, r.reference_doctype), ""),
		}
		for r in rows
	]


@frappe.whitelist()
def get_org_status_detail(organization, reference_doctype, status):
	"""Central-side popup drill-down behind get_org_status_summary — the
	individual records an organization reported as Pending/Failed, with
	its own stated reason. Capped at the source (MAX_STATUS_DETAIL_ROWS in
	org_sync_settings.py) — a huge not-yet-approved backlog is normal, not
	something enumerated in full."""
	rows = frappe.get_all(
		"Org Sync Status Detail",
		filters={"organization": organization, "reference_doctype": reference_doctype, "status": status},
		fields=["record_name", "status", "reason"],
		order_by="creation desc",
	)
	return [{"record": r.record_name, "status": r.status, "reason": r.reason} for r in rows]


FAILED_LINE = re.compile(
	r"(Patient Registration|Patient Claim Form|Network Hospital Budget|Budget Disbursement) (.+?): (delete )?FAILED"
)
MORE_FAILED = re.compile(r"\.\.\.and (\d+) more")


@frappe.whitelist(methods=["GET"])
def get_run_records(run: str) -> dict:
	"""Org-side drill-down for one sync run: which records it sent (and
	exactly when), and which failed. An Org Sync Log row is written when a
	run FINISHES, so a run sent everything whose central_pushed_at falls
	after the previous run finished and up to this one. A record sent again
	later only shows its latest send time. Failures come from the run's own
	summary (it names up to 20), joined to each record's current reason."""
	log = frappe.db.get_value("Org Sync Log", run, ["run_at", "summary"], as_dict=True)
	if not log:
		frappe.throw(frappe._("Sync run not found"), frappe.DoesNotExistError)
	previous = frappe.db.get_value(
		"Org Sync Log", {"run_at": ["<", log.run_at]}, "run_at", order_by="run_at desc"
	)

	sent = []
	for doctype, label, _org_field, _hospital_field, _group in DOCTYPES:
		filters = [["pushed_to_central", "=", 1], ["central_pushed_at", "<=", log.run_at]]
		if previous:
			filters.append(["central_pushed_at", ">", previous])
		for d in frappe.get_all(
			doctype,
			filters=filters,
			fields=["name", "central_pushed_at"],
			order_by="central_pushed_at desc",
			limit_page_length=MAX_ROWS,
		):
			sent.append(
				{
					"record": d.name,
					"doctype": doctype,
					"type": label,
					"status": "Sent",
					"synced_at": d.central_pushed_at,
				}
			)

	failed = []
	for doctype, name, is_delete in FAILED_LINE.findall(log.summary or ""):
		label = STATUS_TYPE_LABEL.get(doctype, doctype)
		if is_delete:
			reason = frappe.db.get_value(
				"Org Sync Deletion",
				{"reference_doctype": doctype, "record_name": name},
				"central_delete_error",
			)
			failed.append(
				{
					"record": name,
					"doctype": "",
					"type": f"{label} (deletion)",
					"status": "Failed",
					"reason": reason or "",
				}
			)
			continue
		current = frappe.db.get_value(
			doctype, name, ["pushed_to_central", "central_push_error"], as_dict=True
		)
		failed.append(
			{
				"record": name,
				"doctype": doctype if current else "",
				"type": label,
				# What happened in this run, plus where the record stands now.
				"status": "Failed",
				"now": "Sent since"
				if current and current.pushed_to_central
				else ("Deleted" if not current else "Still failing"),
				"reason": (current or {}).get("central_push_error") or "",
			}
		)
	more = MORE_FAILED.search(log.summary or "")

	sent.sort(key=lambda r: str(r["synced_at"]), reverse=True)
	return {
		"run_at": log.run_at,
		"window_start": previous,
		"sent": sent[:MAX_ROWS],
		"failed": failed,
		"more_failed": cint(more.group(1)) if more else 0,
	}


@frappe.whitelist()
def get_recent_runs():
	return frappe.get_all(
		"Org Sync Log",
		fields=[
			"name",
			"run_at",
			"status",
			"registrations_pushed",
			"claims_pushed",
			"budgets_pushed",
			"disbursements_pushed",
			"failed_count",
			"summary",
		],
		order_by="run_at desc",
		limit_page_length=10,
	)


@frappe.whitelist()
def get_shared_fields():
	"""Exactly which fields leave this site for central right now — same
	constants AND the same live exclusion list the push job itself reads
	from, so this can never silently drift out of sync with what's
	actually sent."""
	settings = frappe.get_single("Org Sync Settings")
	excluded_registration = excluded_registration_field_names(settings)
	excluded_claim = excluded_claim_field_names(settings)

	result = {
		"Patient Registration": [f for f in REGISTRATION_FIELDS if f not in excluded_registration],
		"Patient Claim Form": [f for f in CLAIM_FIELDS if f not in excluded_claim],
		"Files": [f for f in CLAIM_FILE_FIELDS if f not in excluded_claim],
	}

	excluded_all = excluded_registration | excluded_claim
	if excluded_all:
		excluded_labels = frappe.get_all(
			"Org Sync Shareable Field", filters={"field_name": ["in", list(excluded_all)]}, pluck="label"
		)
		result["Excluded By This Organization"] = excluded_labels

	return result
