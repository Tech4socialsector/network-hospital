"""Endpoints on an organization's own site that the central site calls to
collect this organization's data (the "fetch" way, instead of this site
pushing it).

Only the one user named in Org Sync Settings ("User Central Collects
With") may call them, and only while sync is enabled and set to "Central
Fetches From This Site". They return exactly what the push would have
sent: the same records, the same shared fields, the same files — built by
the same code in org_sync_settings.py. Nothing here changes this site's
data except the "sent to central" markers, which central confirms back
after it has saved each record.
"""

import base64

import frappe
from frappe.utils import cint, now_datetime

from nwp.nwp.doctype.org_sync_settings.org_sync_settings import (
	MAX_STATUS_DETAIL_ROWS,
	STATUS_DOCTYPES,
	_collect_status_report,
	_log_run,
	_validate_files,
	build_payload,
	is_fetch_mode,
	shared_fields,
)

MAX_BATCH = 200


def _settings_for_caller():
	"""Checks the caller may collect, and returns Org Sync Settings."""
	settings = frappe.get_single("Org Sync Settings")
	if not settings.enable_sync:
		frappe.throw(frappe._("Sync to central is switched off on this site."), frappe.PermissionError)
	if not is_fetch_mode(settings):
		frappe.throw(
			frappe._(
				"This site is set to push its data to central, not for central to collect it. "
				"Change 'How Data Reaches Central' in Org Sync Settings on this site first."
			),
			frappe.PermissionError,
		)
	if not settings.central_fetch_user or frappe.session.user != settings.central_fetch_user:
		frappe.throw(
			frappe._("This API key does not belong to the user set to collect data for central."),
			frappe.PermissionError,
		)
	return settings


def _check_doctype(doctype):
	if doctype not in STATUS_DOCTYPES:
		frappe.throw(frappe._("'{0}' is not shared with central.").format(doctype))


@frappe.whitelist(methods=["GET"])
def check_access() -> dict:
	"""Lets central test its connection and key without collecting anything."""
	_settings_for_caller()
	return {"ok": True, "site": frappe.local.site}


def _pending_names(doctype, after, limit):
	"""The records due to go to central, in name order after `after` — the
	same choice the push makes (push_approved_records): only Approved
	claims, the registrations those claims need, and every unsent budget
	and disbursement."""
	if doctype == "Patient Registration":
		prids = frappe.get_all(
			"Patient Claim Form",
			filters={"approval_status": "Approved", "pushed_to_central": 0, "prid": ["is", "set"]},
			pluck="prid",
			distinct=True,
		)
		if not prids:
			return []
		filters = {"name": ["in", prids], "pushed_to_central": 0}
	elif doctype == "Patient Claim Form":
		filters = {"approval_status": "Approved", "pushed_to_central": 0}
	else:
		filters = {"pushed_to_central": 0}

	if after:
		filters = [[doctype, k, *(v if isinstance(v, list) else ["=", v])] for k, v in filters.items()]
		filters.append([doctype, "name", ">", after])
	rows = frappe.get_all(
		doctype,
		filters=filters,
		fields=["name", "prid"] if doctype == "Patient Claim Form" else ["name"],
		order_by="name asc",
		limit_page_length=limit,
	)
	return rows


@frappe.whitelist(methods=["GET"])
def get_pending(doctype: str, after: str | None = None, limit: int = 100) -> dict:
	"""One batch of records still to reach central, with only the shared
	fields. A claim whose attachment is broken comes back with its error
	instead of its data, exactly as the push refuses to send it. A claim
	whose registration failed to reach central is left out for this run,
	the same as the push skips it."""
	settings = _settings_for_caller()
	_check_doctype(doctype)
	limit = max(1, min(cint(limit) or 100, MAX_BATCH))
	fields, file_fields = shared_fields(settings)[doctype]

	rows = _pending_names(doctype, after, limit)
	records = []
	for row in rows:
		if (
			doctype == "Patient Claim Form"
			and row.prid
			and frappe.db.get_value("Patient Registration", row.prid, "central_push_error")
		):
			continue
		doc = frappe.get_doc(doctype, row.name)
		record = {"source_name": doc.name, "modified": str(doc.modified)}
		if file_fields:
			try:
				_validate_files(doc, file_fields)
			except Exception as e:
				record["error"] = str(e)
				records.append(record)
				continue
			record["files"] = {f: doc.get(f) for f in file_fields if doc.get(f)}
		record["data"] = build_payload(doc, fields)
		if doctype == "Patient Claim Form" and row.prid:
			record["source_prid"] = row.prid
		records.append(record)

	return {
		"records": records,
		"next_after": rows[-1].name if len(rows) == limit else None,
	}


@frappe.whitelist(methods=["GET"])
def get_file(doctype: str, name: str, fieldname: str) -> dict:
	"""The content of one shared attachment on a record central is
	collecting — only a file field this site shares, on a record that is
	still due to go to central."""
	settings = _settings_for_caller()
	_check_doctype(doctype)
	_fields, file_fields = shared_fields(settings)[doctype]
	if fieldname not in file_fields:
		frappe.throw(frappe._("'{0}' is not shared with central.").format(fieldname), frappe.PermissionError)
	if frappe.db.get_value(doctype, name, "pushed_to_central") != 0:
		frappe.throw(frappe._("This record is not waiting to go to central."), frappe.PermissionError)
	file_url = frappe.db.get_value(doctype, name, fieldname)
	if not file_url:
		return {}
	file_doc = frappe.get_doc("File", {"file_url": file_url})
	content = file_doc.get_content()
	if isinstance(content, str):
		content = content.encode("utf-8")
	return {"file_name": file_doc.file_name, "content_base64": base64.b64encode(content).decode()}


@frappe.whitelist(methods=["POST"])
def confirm(doctype: str, results: str | list) -> dict:
	"""Central reports back what it saved. A saved record is marked sent,
	exactly as after a successful push — unless it was edited here after
	central collected it, in which case it stays waiting so the edit goes
	on the next run. A failed record keeps central's reason, shown on this
	site the same as a failed push."""
	_settings_for_caller()
	_check_doctype(doctype)
	results = frappe.parse_json(results) if isinstance(results, str) else (results or [])
	marked = 0
	for r in results:
		name = r.get("source_name")
		if not name or not frappe.db.exists(doctype, name):
			continue
		if r.get("ok"):
			if r.get("modified") and str(frappe.db.get_value(doctype, name, "modified")) != r["modified"]:
				continue
			frappe.db.set_value(
				doctype,
				name,
				{"pushed_to_central": 1, "central_push_error": "", "central_pushed_at": now_datetime()},
				update_modified=False,
			)
			marked += 1
		else:
			frappe.db.set_value(
				doctype,
				name,
				"central_push_error",
				str(r.get("error") or "Central could not save this record.")[:2000],
				update_modified=False,
			)
	return {"ok": True, "marked": marked}


@frappe.whitelist(methods=["GET"])
def get_pending_deletions() -> list:
	"""Records deleted here after they reached central, for central to remove."""
	_settings_for_caller()
	rows = frappe.get_all(
		"Org Sync Deletion",
		filters={"sent_to_central": 0},
		fields=["name", "reference_doctype", "record_name", "owner"],
		order_by="creation asc",
	)
	return [
		{
			"name": d.name,
			"reference_doctype": d.reference_doctype,
			"record_name": d.record_name,
			"deleted_by": frappe.utils.get_fullname(d.owner),
		}
		for d in rows
	]


@frappe.whitelist(methods=["POST"])
def confirm_deletions(results: str | list) -> dict:
	_settings_for_caller()
	results = frappe.parse_json(results) if isinstance(results, str) else (results or [])
	for r in results:
		if not r.get("name") or not frappe.db.exists("Org Sync Deletion", r["name"]):
			continue
		if r.get("ok"):
			frappe.db.set_value(
				"Org Sync Deletion", r["name"], {"sent_to_central": 1, "central_delete_error": ""}
			)
		else:
			frappe.db.set_value(
				"Org Sync Deletion", r["name"], "central_delete_error", str(r.get("error") or "")[:2000]
			)
	return {"ok": True}


@frappe.whitelist(methods=["GET"])
def get_status_report() -> dict:
	"""This site's own counts and pending/failed reasons, the same report
	the push sends after every run (capped at MAX_STATUS_DETAIL_ROWS rows)."""
	_settings_for_caller()
	summaries, details = _collect_status_report()
	return {"summaries": summaries, "details": details, "max_rows": MAX_STATUS_DETAIL_ROWS}


@frappe.whitelist(methods=["POST"])
def record_run(result: str | dict) -> dict:
	"""Central tells this site how its collection went, so Org Sync
	Settings and the run history here show it like a push run."""
	settings = _settings_for_caller()
	result = frappe.parse_json(result) if isinstance(result, str) else (result or {})
	full = {
		"registrations_pushed": cint(result.get("registrations_pushed")),
		"claims_pushed": cint(result.get("claims_pushed")),
		"budgets_pushed": cint(result.get("budgets_pushed")),
		"disbursements_pushed": cint(result.get("disbursements_pushed")),
		"deletions_pushed": cint(result.get("deletions_pushed")),
		"failed_count": cint(result.get("failed_count")),
		"summary": str(result.get("summary") or "")[:60000],
	}
	now = now_datetime()
	settings.db_set("last_run_at", now)
	settings.db_set("last_scheduled_run_at", now)
	settings.db_set(
		"last_run_status", "Collected by central — " + str(result.get("short_summary") or "")[:1000]
	)
	_log_run(full)
	return {"ok": True}
