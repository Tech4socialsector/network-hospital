"""A partner organization known to the central site, whose data central
collects from the organization's own site on a schedule.

The fetch asks the organization's site (nwp.api.central_fetch) for the
records due to come across, saves each one (nwp.api.org_sync.save_record /
remove_record / save_status_report), then tells the organization's site what was saved so
it marks those records as sent. Anything that fails stays waiting on the
organization's site and is collected again on the next run, so a site that
was down simply catches up when it is back.
"""

from datetime import datetime

import frappe
import requests
from croniter import croniter
from frappe.model.document import Document
from frappe.utils import cint, get_datetime, now_datetime

from nwp.api.org_sync import remove_record, save_record, save_status_report
from nwp.nwp.doctype.org_sync_settings.org_sync_settings import (
	ALLOWED_INTERVAL_MINUTES,
	daily_cron,
	interval_cron,
)

PARTNER_METHOD = "nwp.api.central_fetch."
DAILY_FREQUENCY = "Daily At A Specific Time"
BATCH_SIZE = 100
# The order matters: a claim needs its registration on central first.
FETCH_ORDER = [
	("Patient Registration", "registrations_pushed", "Patient Registration"),
	("Patient Claim Form", "claims_pushed", "Patient Claim Form"),
	("Network Hospital Budget", "budgets_pushed", "Budget"),
	("Budget Disbursement", "disbursements_pushed", "Disbursement"),
]


class SyncPartnerOrganization(Document):
	def validate(self):
		self.partner_url = (self.partner_url or "").strip().rstrip("/")
		if self.partner_url and not self.partner_url.startswith(("http://", "https://")):
			frappe.throw(frappe._("Organization Site URL must start with https:// (or http://)."))
		if (
			self.fetch_frequency != DAILY_FREQUENCY
			and cint(self.fetch_interval_minutes) not in ALLOWED_INTERVAL_MINUTES
		):
			frappe.throw(
				frappe._(
					"Fetch Every (minutes) must be one of: {0}, so the fetch can repeat at exactly that interval."
				).format(", ".join(str(m) for m in ALLOWED_INTERVAL_MINUTES))
			)

	def on_update(self):
		sync_scheduled_jobs()

	def on_trash(self):
		sync_scheduled_jobs(exclude=self.name)


class PartnerError(Exception):
	"""The organization's site could not be reached or refused the request."""


def _error_text(response):
	try:
		body = response.json()
	except ValueError:
		return f"{response.status_code}: {(response.text or '')[:300]}"
	messages = body.get("_server_messages")
	if messages:
		try:
			parsed = [frappe.parse_json(m).get("message", m) for m in frappe.parse_json(messages)]
			return " | ".join(frappe.utils.strip_html(str(p)) for p in parsed)
		except Exception:
			pass
	return str(body.get("exception") or body.get("exc_type") or response.status_code)


class PartnerClient:
	def __init__(self, partner):
		self.base = partner.partner_url.rstrip("/") + "/api/method/" + PARTNER_METHOD
		secret = partner.get_password("api_secret", raise_exception=False)
		self.session = requests.Session()
		self.session.headers["Authorization"] = f"token {partner.api_key}:{secret}"

	def call(self, method, http="GET", timeout=60, **params):
		url = self.base + method
		try:
			if http == "GET":
				response = self.session.get(url, params=params, timeout=timeout)
			else:
				response = self.session.post(
					url,
					data=frappe.as_json(params),
					timeout=timeout,
					headers={"Content-Type": "application/json"},
				)
		except requests.exceptions.RequestException as e:
			raise PartnerError(f"Could not reach the organization's site: {e.__class__.__name__}") from e
		if response.status_code >= 400:
			raise PartnerError(f"The organization's site refused the request — {_error_text(response)}")
		return response.json().get("message")


def _save_one(partner_name, client, doctype, record):
	"""Saves one collected record. Returns the result to confirm back."""
	result = {"source_name": record["source_name"], "modified": record.get("modified")}
	if record.get("error"):
		return {**result, "ok": False, "error": record["error"]}
	try:
		files = {}
		for fieldname in record.get("files") or {}:
			payload = client.call(
				"get_file", doctype=doctype, name=record["source_name"], fieldname=fieldname, timeout=120
			)
			if payload:
				files[fieldname] = payload
		saved = save_record(
			partner_name,
			doctype,
			record["source_name"],
			record.get("data") or {},
			files,
			record.get("source_prid"),
		)
	except PartnerError:
		raise
	except Exception as e:
		frappe.db.rollback()
		return {**result, "ok": False, "error": str(e)[:2000] or e.__class__.__name__}
	if not saved.get("ok"):
		frappe.db.rollback()
		return {**result, "ok": False, "error": saved.get("error") or "Central could not save this record."}
	return {**result, "ok": True}


def _fetch_doctype(partner_name, client, doctype, failures):
	saved = 0
	after = None
	while True:
		batch = client.call("get_pending", doctype=doctype, after=after or "", limit=BATCH_SIZE)
		records = batch.get("records") or []
		results = [_save_one(partner_name, client, doctype, r) for r in records]
		if results:
			client.call("confirm", http="POST", doctype=doctype, results=results)
		for r in results:
			if r["ok"]:
				saved += 1
			else:
				failures.append(f"{doctype} {r['source_name']}: FAILED")
		after = batch.get("next_after")
		if not after:
			return saved


def _fetch_deletions(partner_name, client, failures):
	results = []
	for d in client.call("get_pending_deletions") or []:
		try:
			out = remove_record(partner_name, d["reference_doctype"], d["record_name"], d.get("deleted_by"))
			ok, error = bool(out.get("ok")), out.get("error")
		except Exception as e:
			frappe.db.rollback()
			ok, error = False, str(e)[:2000]
		results.append({"name": d["name"], "ok": ok, "error": error})
		if not ok:
			failures.append(f"{d['reference_doctype']} {d['record_name']}: delete FAILED")
	if results:
		client.call("confirm_deletions", http="POST", results=results)
	return sum(1 for r in results if r["ok"])


def run_fetch(partner_name):
	"""Collects everything due from one organization's site. Returns the
	counts recorded in Org Sync Log."""
	partner = frappe.get_doc("Sync Partner Organization", partner_name)
	client = PartnerClient(partner)
	client.call("check_access")

	counts = {key: 0 for _d, key, _l in FETCH_ORDER}
	failures = []
	for doctype, key, _label in FETCH_ORDER:
		counts[key] = _fetch_doctype(partner_name, client, doctype, failures)
	counts["deletions_pushed"] = _fetch_deletions(partner_name, client, failures)

	report = client.call("get_status_report") or {}
	save_status_report(partner_name, report.get("summaries") or [], report.get("details") or [])

	short = " | ".join(f"{label}: {counts[key]} received" for _d, key, label in FETCH_ORDER)
	short += f" | Deletions: {counts['deletions_pushed']} done"
	if failures:
		short += f" | {len(failures)} failed"
	summary = short
	if failures:
		summary += " | " + " | ".join(failures[:20])
		if len(failures) > 20:
			summary += f" | ...and {len(failures) - 20} more"
	return {**counts, "failed_count": len(failures), "summary": summary[:60000], "short_summary": short}


def fetch_partner(partner_name, notify_user=None):
	"""Background job: one fetch run for one organization, recorded on the
	partner record, in Org Sync Log, and on the organization's own site."""
	if not frappe.db.get_value("Sync Partner Organization", partner_name, "partner_url"):
		return
	started = now_datetime()
	try:
		result = run_fetch(partner_name)
		error = ""
	except Exception as e:
		frappe.db.rollback()
		error = str(e) if isinstance(e, PartnerError) else f"{e.__class__.__name__}: {e}"
		if not isinstance(e, PartnerError):
			frappe.log_error(title=f"Central fetch failed: {partner_name}")
		result = {key: 0 for _d, key, _l in FETCH_ORDER}
		result.update(
			deletions_pushed=0,
			failed_count=1,
			summary="FAILED — " + error[:2000],
			short_summary="FAILED — " + error[:500],
		)

	pushed_anything = any(result[k] for k in (*[k for _d, k, _l in FETCH_ORDER], "deletions_pushed"))
	if not result["failed_count"]:
		status = "Success"
	elif error or not pushed_anything:
		status = "Failed"
	else:
		status = "Partial Failure"

	values = {
		"last_fetch_at": started,
		"last_fetch_status": result["short_summary"],
		"last_fetch_error": error,
	}
	if not error:
		values["last_successful_fetch_at"] = started
		values["failed_fetch_runs"] = (
			0
			if status == "Success"
			else cint(frappe.db.get_value("Sync Partner Organization", partner_name, "failed_fetch_runs")) + 1
		)
	else:
		values["failed_fetch_runs"] = (
			cint(frappe.db.get_value("Sync Partner Organization", partner_name, "failed_fetch_runs")) + 1
		)
	frappe.db.set_value("Sync Partner Organization", partner_name, values, update_modified=False)

	frappe.get_doc(
		{
			"doctype": "Org Sync Log",
			"run_at": now_datetime(),
			"status": status,
			"organization": partner_name,
			"registrations_pushed": result["registrations_pushed"],
			"claims_pushed": result["claims_pushed"],
			"budgets_pushed": result["budgets_pushed"],
			"disbursements_pushed": result["disbursements_pushed"],
			"deletions_pushed": result["deletions_pushed"],
			"failed_count": result["failed_count"],
			"summary": result["summary"],
		}
	).insert(ignore_permissions=True)
	# Saved before telling the organization's site and the user, which can
	# fail or take a while; a long background job, not a web request.
	frappe.db.commit()  # nosemgrep

	if not error:
		# Best effort: lets the organization's own site show this run too.
		try:
			PartnerClient(frappe.get_doc("Sync Partner Organization", partner_name)).call(
				"record_run", http="POST", result=result
			)
		except Exception:
			pass

	_maybe_alert(partner_name, values["failed_fetch_runs"], result["short_summary"])

	if notify_user:
		frappe.publish_realtime(
			"org_sync_push_complete",
			{
				"title": f"Fetch from {partner_name} complete"
				if not error
				else f"Fetch from {partner_name} failed",
				"message": result["short_summary"],
			},
			user=notify_user,
		)


def _maybe_alert(partner_name, failed_runs, last_status):
	"""One email when an organization's fetch first reaches the failure
	threshold in a row (Alert Email in Org Sync Settings on central)."""
	settings = frappe.db.get_singles_dict("Org Sync Settings")
	email = settings.get("alert_email")
	threshold = cint(settings.get("failure_alert_threshold")) or 3
	if not email or failed_runs != threshold:
		return
	frappe.sendmail(
		recipients=[email],
		subject=f"NWP: fetching data from {partner_name} has failed {threshold} times in a row",
		message=(
			f"Central has not been able to collect data from <b>{frappe.utils.escape_html(partner_name)}</b> "
			f"for {threshold} runs in a row.<br>Latest result: {frappe.utils.escape_html(last_status)}<br><br>"
			"Check Central Sync Status or the organization's Sync Partner Organization record."
		),
	)


def _job_id(partner_name):
	return f"nwp_central_fetch::{partner_name}"


def enqueue_fetch(partner_name, notify_user=None):
	return frappe.enqueue(
		fetch_partner,
		queue="long",
		timeout=3600,
		job_id=_job_id(partner_name),
		deduplicate=True,
		partner_name=partner_name,
		notify_user=notify_user,
	)


# The scheduled fetch runs as its own Scheduled Job Type(s), created from the
# Fetch partners (see sync_scheduled_jobs): one job per distinct schedule,
# firing at exactly the chosen time. Nothing polls every few minutes.
SCHEDULED_JOB_METHOD = (
	"nwp.nwp.doctype.sync_partner_organization.sync_partner_organization.run_scheduled_fetch"
)


def _fetch_cron(partner):
	if partner.fetch_frequency == DAILY_FREQUENCY:
		return daily_cron(partner.fetch_time or "05:00:00")
	return interval_cron(partner.fetch_interval_minutes)


def _get_or_create_scheduler_event():
	"""bench migrate deletes every Scheduled Job Type that isn't listed in
	hooks.py unless it's linked to a Scheduler Event, so this link keeps
	the jobs alive across deploys."""
	name = frappe.db.get_value("Scheduler Event", {"method": SCHEDULED_JOB_METHOD})
	if name:
		return name
	return (
		frappe.get_doc(
			{
				"doctype": "Scheduler Event",
				"scheduled_against": "Sync Partner Organization",
				"method": SCHEDULED_JOB_METHOD,
			}
		)
		.insert(ignore_permissions=True)
		.name
	)


def sync_scheduled_jobs(exclude=None):
	"""Keeps exactly one Scheduled Job Type per distinct schedule used by a
	partner with a site URL, and removes the rest (none at all on a site
	with no such partner). Safe to call any number of times. Runs on every partner
	save or delete, after every migrate, and hourly as a self-check."""
	wanted = {
		_fetch_cron(p)
		for p in frappe.get_all(
			"Sync Partner Organization",
			filters={"partner_url": ["is", "set"]},
			fields=["name", "fetch_frequency", "fetch_interval_minutes", "fetch_time"],
		)
		if p.name != exclude
	}
	have = set()
	for job in frappe.get_all(
		"Scheduled Job Type",
		filters={"method": SCHEDULED_JOB_METHOD},
		fields=["name", "frequency", "cron_format"],
	):
		if job.frequency == "Cron" and job.cron_format in wanted and job.cron_format not in have:
			have.add(job.cron_format)
		else:
			frappe.delete_doc("Scheduled Job Type", job.name, ignore_permissions=True)

	missing = wanted - have
	if not missing:
		return
	event = _get_or_create_scheduler_event()
	for cron in sorted(missing):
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


def is_due(partner, now=None):
	"""Whether a partner's scheduled run is due: its own schedule has
	fired since its last scheduled fetch. Fetch Now doesn't count."""
	if not partner.last_scheduled_fetch_at:
		return True
	now = now or now_datetime()
	last_fire = croniter(_fetch_cron(partner), now).get_prev(datetime)
	return get_datetime(partner.last_scheduled_fetch_at) < last_fire


def run_scheduled_fetch():
	"""What the scheduled job calls, at exactly a partner's set time. Starts
	the fetch for each partner whose own schedule has come."""
	now = now_datetime()
	partners = frappe.get_all(
		"Sync Partner Organization",
		filters={"partner_url": ["is", "set"]},
		fields=["name", "fetch_frequency", "fetch_interval_minutes", "fetch_time", "last_scheduled_fetch_at"],
	)
	for p in partners:
		if is_due(p, now):
			frappe.db.set_value(
				"Sync Partner Organization", p.name, "last_scheduled_fetch_at", now, update_modified=False
			)
			# Saved before queueing, so a second job firing at the same
			# moment never starts the same run twice.
			frappe.db.commit()  # nosemgrep
			enqueue_fetch(p.name)


def scheduled_fetch():
	"""Kept only so a leftover call from the old every-5-minutes hooks.py
	entry, firing during a deploy before migrate removes it, does nothing."""
	return None


@frappe.whitelist(methods=["POST"])
def fetch_now(partner: str) -> str:
	frappe.only_for("System Manager")
	if not frappe.db.get_value("Sync Partner Organization", partner, "partner_url"):
		frappe.throw(frappe._("Fill in the Organization Site URL for {0} first.").format(partner))
	job = enqueue_fetch(partner, notify_user=frappe.session.user)
	if not job:
		return frappe._("A fetch from {0} is already running — check back shortly.").format(partner)
	return frappe._("Fetching from {0} — you'll see a message when it finishes.").format(partner)


@frappe.whitelist(methods=["POST"])
def test_connection(partner: str) -> str:
	frappe.only_for("System Manager")
	doc = frappe.get_doc("Sync Partner Organization", partner)
	if not doc.partner_url:
		frappe.throw(frappe._("Fill in the Organization Site URL first."))
	try:
		PartnerClient(doc).call("check_access", timeout=20)
	except PartnerError as e:
		frappe.throw(str(e), title=frappe._("Connection failed"))
	return frappe._("Connected to {0}. The key works and the site is set for central to collect.").format(
		doc.partner_url
	)


@frappe.whitelist(methods=["GET"])
def get_connections() -> list:
	"""For Central Sync Status: how each organization's data reaches central."""
	frappe.only_for("System Manager")
	return frappe.get_all(
		"Sync Partner Organization",
		fields=[
			"name",
			"partner_url",
			"fetch_frequency",
			"fetch_interval_minutes",
			"fetch_time",
			"last_fetch_at",
			"last_fetch_status",
			"last_successful_fetch_at",
			"last_fetch_error",
		],
		order_by="name asc",
	)
