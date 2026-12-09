# Copyright (c) 2026, TFSS and contributors
# For license information, please see license.txt

import re
from datetime import datetime, timedelta

import frappe
import requests
import urllib3
from croniter import croniter
from frappe import _
from frappe.model.document import Document
from frappe.utils import cint, flt, get_datetime, get_time, getdate, now_datetime

from nwp.nwp.doctype.org_sync_settings.org_sync_settings import (
	ALLOWED_INTERVAL_MINUTES,
	DAILY_FREQUENCY,
	daily_cron,
	interval_cron,
)

# The NWP account head and the Tribal top-up rate are no longer fixed
# here — each hospital's own record (Contribution tab) holds its own
# values, read inside _standard_nwp_split() below.

# Which other account heads count as an "other donor" contribution (and
# whose) is NOT hardcoded here — it's looked up against the Other Donor
# Name list (each record's Discount Account Head field) at sync time, so
# adding a new donor is a data entry, not a code change. See
# _other_donor_for_account_head() below.

# The verify=False calls below are intentional (self-signed/expired certs
# are common on hospital-run servers, LAN-only) — this just stops urllib3
# logging a warning for every single request.
urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)


class HMISSyncSettings(Document):
	def validate(self):
		if (
			self.enable_hmis_sync
			and self.sync_frequency != DAILY_FREQUENCY
			and cint(self.poll_interval_minutes) not in ALLOWED_INTERVAL_MINUTES
		):
			frappe.throw(
				_(
					"Poll Interval must be one of: {0} minutes, so the sync can repeat at exactly that interval."
				).format(", ".join(str(m) for m in ALLOWED_INTERVAL_MINUTES))
			)

	def on_update(self):
		sync_scheduled_jobs()

	def on_trash(self):
		sync_scheduled_jobs(exclude=self.name)


def _active_settings():
	"""One sync run per enabled hospital record — each hospital's own
	HMIS, database names and queries are entirely its own record's data,
	not anything hardcoded here. Adding a new hospital (even one on a
	different HMIS entirely) is a new record, never a code change."""
	names = frappe.get_all("HMIS Sync Settings", filters={"enable_hmis_sync": 1}, pluck="name")
	return [frappe.get_doc("HMIS Sync Settings", name) for name in names]


def _metabase_login(settings):
	url = (settings.metabase_url or "").rstrip("/")
	email = settings.metabase_email
	password = settings.get_password("metabase_password", raise_exception=False)

	if not (url and email and password):
		frappe.throw(_("Please fill Metabase URL, Email and Password, then Save."))

	try:
		# verify=False — this hospital's server may have an expired/
		# self-signed certificate; safe enough since the connection stays
		# inside the hospital's own network. Switch to verify=True once
		# their IT renews it.
		r = requests.post(
			f"{url}/api/session",
			json={"username": email, "password": password},
			timeout=20,
			verify=False,
		)
	except requests.exceptions.SSLError:
		frappe.throw(
			f"SSL certificate problem when connecting to {url}. "
			"This hospital's Metabase server may be using a self-signed certificate."
		)
	except requests.exceptions.RequestException as e:
		frappe.throw(
			f"Cannot reach Metabase at {url}.<br>Check the URL and that this "
			f"Frappe server has network access to it.<br><small>{e}</small>"
		)

	if r.status_code in (400, 401):
		frappe.throw(_("Metabase rejected the login. Check the Email and Password."))
	if not r.ok:
		frappe.throw(f"Metabase login failed (HTTP {r.status_code}): {r.text[:300]}")

	return url, r.json()["id"]


def _metabase_logout(url, token):
	try:
		requests.delete(f"{url}/api/session", headers={"X-Metabase-Session": token}, timeout=10, verify=False)
	except requests.exceptions.RequestException:
		pass


def _get_db_id(url, token, name):
	r = requests.get(f"{url}/api/database", headers={"X-Metabase-Session": token}, timeout=20, verify=False)
	r.raise_for_status()
	dbs = r.json()
	dbs = dbs.get("data", []) if isinstance(dbs, dict) else dbs
	by_name = {d["name"].lower(): d["id"] for d in dbs}
	db_id = by_name.get((name or "").lower())
	if not db_id:
		frappe.throw(f"Database '{name}' not found in Metabase (found: {', '.join(d['name'] for d in dbs)})")
	return db_id


def _native_query(url, token, db_id, sql, limit=None):
	"""Runs a native SQL query through Metabase and returns the rows as a
	list of plain dicts — column name -> value."""
	if limit:
		# Appended directly, not wrapped as "SELECT * FROM (...) t LIMIT n"
		# — that derived-table form makes MySQL enforce unique column
		# names, which a SELECT * join may intentionally not have.
		sql = f"{sql.strip().rstrip(';')} LIMIT {int(limit)}"
	r = requests.post(
		f"{url}/api/dataset",
		headers={"X-Metabase-Session": token},
		# Metabase's /api/dataset caps results at 2000 rows by default —
		# this constraint overrides that cap so a large backfill isn't
		# silently truncated.
		json={
			"database": db_id,
			"type": "native",
			"native": {"query": sql},
			"constraints": {"max-results": 1000000, "max-results-bare-rows": 1000000},
		},
		timeout=60,
		verify=False,
	)
	r.raise_for_status()
	result = r.json()
	if result.get("error") or result.get("status") == "failed":
		frappe.throw(f"Metabase query failed: {result.get('error')}")
	data = result.get("data", {})
	cols = [c.get("name") for c in data.get("cols", [])]
	return [dict(zip(cols, row, strict=False)) for row in data.get("rows", [])]


def _sync_from_date(settings):
	"""An explicit "Sync From Date" always wins; otherwise today minus
	"Sync Days" (both queries take this same cutoff). "Sync Days" = 0
	means today only — cint(0) is falsy, so this can't be "or 3" (that
	would silently turn 0 back into 3)."""
	if settings.sync_from_date:
		return getdate(settings.sync_from_date)
	days = cint(settings.sync_days) if settings.sync_days not in (None, "") else 3
	return now_datetime().date() - timedelta(days=days)


# Overlap when picking up edits, so nothing slips through between runs
# (clock differences between servers, Odoo storing times in UTC, a run
# that was still writing when the last one finished).
CHANGED_SINCE_OVERLAP = timedelta(days=1)


def _changed_since(settings, watermark_field):
	"""For a query's {changed_since}: records edited in the HMIS after this
	moment are fetched again even when their visit/bill date is older than
	the Sync Days window — so a diagnosis added later, a corrected bill or a
	changed registration status reaches our logs too. Based on the last
	SUCCESSFUL sync of that source, so a failed run doesn't skip edits; the
	very first run falls back to the normal sync window."""
	from_date = datetime.combine(_sync_from_date(settings), datetime.min.time())
	last_success = settings.get(watermark_field)
	if not last_success or not settings.sync_start_date:
		# No Sync Start Date: edits are only picked up inside the Sync Days
		# window — without a floor, edits would pull in years-old records
		# (Odoo marks old bills as changed when e.g. a payment is posted).
		return from_date.strftime("%Y-%m-%d %H:%M:%S")
	since = min(from_date, frappe.utils.get_datetime(last_success) - CHANGED_SINCE_OVERLAP)
	return since.strftime("%Y-%m-%d %H:%M:%S")


def _before_sync_start(settings, *dates):
	"""True when every given date (visit start/discharge, or bill date) is
	before this hospital's Sync Start Date — such a record is skipped even
	if the HMIS returned it because it was edited."""
	if not settings.sync_start_date:
		return False
	start = getdate(settings.sync_start_date)
	present = [getdate(str(d)[:10]) for d in dates if d]
	return bool(present) and all(d < start for d in present)


def _bahmni_patient_visit_query(settings):
	if not settings.patient_visit_query:
		frappe.throw(f"{settings.hospital_name}: Patient Visit Query is not set (Queries tab).")
	return settings.patient_visit_query.format(
		from_date=_sync_from_date(settings),
		changed_since=_changed_since(settings, "last_bahmni_sync_on"),
	)


def _odoo_invoice_query(settings):
	if not settings.invoice_query:
		frappe.throw(f"{settings.hospital_name}: Invoice Query is not set (Queries tab).")
	return settings.invoice_query.format(
		from_date=_sync_from_date(settings),
		changed_since=_changed_since(settings, "last_odoo_sync_on"),
	)


def _odoo_return_query(settings):
	"""Optional — a hospital without a Return Query simply has no returns
	taken off its bills."""
	if not (settings.get("return_query") or "").strip():
		return None
	return settings.return_query.format(
		from_date=_sync_from_date(settings),
		changed_since=_changed_since(settings, "last_odoo_sync_on"),
	)


# Patient IDs go into the Patient Details Query as quoted SQL literals, so
# only plain ID characters are let through (Bahmni/Odoo IDs look like
# "14-2487") — anything else is simply not looked up.
_SAFE_PATIENT_ID = re.compile(r"^[A-Za-z0-9\-_/. ]{1,64}$")
PATIENT_LOOKUP_BATCH = 500


def fetch_bahmni_patients(url, token, settings, patient_ids):
	"""Looks up patients directly by patient ID in this hospital's own
	patient database (Patient Details Query, Queries tab) — independent of
	visits, so a patient who only ever came for medicine (an Odoo bill but
	no Bahmni visit) still gets their registration status, age, gender and
	address. Returns {patient_id: row}; empty when the query isn't set."""
	if not (settings.patient_details_query or "").strip():
		return {}

	ids = sorted({pid for pid in patient_ids if pid and _SAFE_PATIENT_ID.match(pid)})
	if not ids:
		return {}

	db_id = _get_db_id(url, token, settings.patient_visit_database)
	patients = {}
	for start in range(0, len(ids), PATIENT_LOOKUP_BATCH):
		batch = ids[start : start + PATIENT_LOOKUP_BATCH]
		id_list = ", ".join(f"'{pid}'" for pid in batch)
		sql = settings.patient_details_query.replace("{patient_ids}", id_list)
		for row in _native_query(url, token, db_id, sql):
			if row.get("patient_id"):
				patients[row["patient_id"]] = row
	return patients


def _sanitize_for_doctype(doctype, row):
	"""Frappe's Int/Float/Check columns are created NOT NULL DEFAULT 0 —
	writing Python None into one (a source value that was genuinely NULL,
	e.g. an invoice with no payment term) fails at the DB level. Swap None
	for a type-appropriate empty value using this doctype's own field
	metadata, so any null source column lands safely regardless of which
	table it is.

	Also trims a "Date" field's value to just its date part — Metabase
	returns a source DATE column as a full ISO datetime with a timezone
	offset (e.g. "2026-11-14T00:00:00+05:30"), which MySQL's own DATE
	column type rejects outright.
	"""
	meta = frappe.get_meta(doctype)
	numeric_fields = {
		df.fieldname for df in meta.fields if df.fieldtype in ("Int", "Float", "Currency", "Check", "Percent")
	}
	date_fields = {df.fieldname for df in meta.fields if df.fieldtype == "Date"}
	out = {}
	for k, v in row.items():
		if v is None and k in numeric_fields:
			v = 0
		elif v is not None and k in date_fields and isinstance(v, str):
			v = v[:10]
		out[k] = v
	return out


_NUMERIC_TYPES = ("Int", "Float", "Currency", "Check", "Percent")


def _same_value(fieldtype, old, new):
	if fieldtype in _NUMERIC_TYPES:
		return flt(old, 2) == flt(new, 2)
	if fieldtype == "Date":
		return (getdate(old) if old else None) == (getdate(new) if new else None)
	return str(old if old is not None else "").strip() == str(new if new is not None else "").strip()


def _upsert_log(doctype, name, values):
	"""Creates the log row, or updates it only when something actually
	changed in the HMIS. Edited records are fetched again on every sync
	({changed_since} in the queries) and Odoo marks a bill as changed for
	things we don't store (e.g. a payment), so writing every fetched row
	would make "updated" meaningless. Returns (created / updated /
	unchanged, {field: new value} of what changed)."""
	if not frappe.db.exists(doctype, name):
		doc = frappe.new_doc(doctype)
		doc.update(values)
		doc.insert(ignore_permissions=True)
		return "created", {}

	meta = frappe.get_meta(doctype)
	fields = [k for k in values if meta.has_field(k)]
	current = frappe.db.get_value(doctype, name, fields, as_dict=True) or {}
	changed = {
		k: values[k]
		for k in fields
		if not _same_value(meta.get_field(k).fieldtype, current.get(k), values[k])
	}
	if not changed:
		return "unchanged", {}
	frappe.db.set_value(doctype, name, changed)
	return "updated", changed


# Fields of a visit that describe the patient (from their Bahmni
# registration) rather than the visit itself.
PATIENT_FIELDS = ("patient_name", "age", "gender", "district", "state", "registration_status")


def new_changes():
	"""What was edited in the HMIS during one sync run — only these flow on
	into Patient Registration / Claim Form, so a record nobody edited (and
	a correction staff typed into our app) isn't rewritten on every run."""
	return frappe._dict(visits=set(), bills=set(), patients=set(), status_patients=set())


def _note_visit_change(changes, visit_name, patient_id, changed):
	if changes is None or not changed:
		return
	changes.visits.add(visit_name)
	if any(f in changed for f in PATIENT_FIELDS):
		changes.patients.add(patient_id)
	if "registration_status" in changed:
		changes.status_patients.add(patient_id)


def _visit_has_invoice(patient_id, date_of_visit, date_of_discharge):
	"""Checked against Odoo Invoice Log (already synced by an earlier run) —
	the patient/visit source and the billing source are separate databases
	(possibly for different HMIS entirely, per hospital), so this can't be
	a single SQL join; it's the same cross-database pattern used for
	bahmni_registration_status, just the other direction. A visit and its
	invoice landing in the very same sync run won't match here yet (the
	invoice hasn't been synced this run), but will on the next run, as
	long as the visit is still inside the "Sync Days" window by then."""
	if not patient_id or not date_of_visit:
		return False
	date_of_visit = date_of_visit[:10] if isinstance(date_of_visit, str) else date_of_visit
	date_of_discharge = date_of_discharge[:10] if isinstance(date_of_discharge, str) else date_of_discharge
	return bool(
		frappe.db.exists(
			"Odoo Invoice Log",
			{
				"patient_id": patient_id,
				"invoice_date": ["between", [date_of_visit, date_of_discharge or date_of_visit]],
			},
		)
	)


def sync_bahmni_patient_visits(url, token, settings, changes=None):
	"""Lands this hospital's raw patient+visit row in Bahmni Patient Visit
	Log, as-is — no mapping into Patient Registration here. A separate,
	later step reads this log and does that mapping, once the
	fields/matching are confirmed.

	Only visits that already have a matching invoice go into this log.
	A visit with no bill (the patient came but took no bill, or billing
	isn't done yet) is kept in Bahmni Unbilled Visit instead, so the
	hospital's full visit count can be shown; it moves into this log by
	itself once its bill is synced (promote_billed_visits)."""
	fetched = created = updated = 0
	promote_billed_visits()
	db_id = _get_db_id(url, token, settings.patient_visit_database)
	rows = _native_query(url, token, db_id, _bahmni_patient_visit_query(settings))
	fetched = len(rows)

	for row in rows:
		visit_id = row.get("visit_id")
		if not visit_id:
			continue
		# Bahmni's visit_id is a number; the log's names are text (and Bill
		# Only visits are named after bill numbers like "INV/2026/44150").
		# Looking up a number would make MariaDB compare every name as a
		# number and fail on those — so always use the text form.
		visit_id = str(visit_id)
		row["visit_id"] = visit_id

		if _before_sync_start(settings, row.get("date_of_visit"), row.get("date_of_discharge")):
			continue

		if not _visit_has_invoice(
			row.get("patient_id"), row.get("date_of_visit"), row.get("date_of_discharge")
		):
			_upsert_log(UNBILLED_VISIT, visit_id, _sanitize_for_doctype(UNBILLED_VISIT, row))
			continue
		if frappe.db.exists(UNBILLED_VISIT, visit_id):
			frappe.delete_doc(UNBILLED_VISIT, visit_id, ignore_permissions=True, force=True)

		row = _sanitize_for_doctype("Bahmni Patient Visit Log", row)
		result, changed = _upsert_log("Bahmni Patient Visit Log", visit_id, row)
		created += result == "created"
		updated += result == "updated"
		_note_visit_change(changes, visit_id, row.get("patient_id"), changed)

	return fetched, created, updated


UNBILLED_VISIT = "Bahmni Unbilled Visit"
UNBILLED_FIELDS = (
	"visit_id",
	"patient_id",
	"patient_name",
	"age",
	"gender",
	"treatment_category",
	"district",
	"state",
	"date_of_visit",
	"date_of_discharge",
	"visit_status",
	"registration_status",
	"diagnosis",
	"visit_details",
)


def promote_billed_visits():
	"""An unbilled visit whose bill has since been synced becomes a normal
	billed visit: it is added to Bahmni Patient Visit Log (from where it is
	registered and claimed like any other) and taken out of the unbilled
	log. Catches bills that arrive after the visit has left the sync window."""
	# the same "bill inside the visit's dates" test as _visit_has_invoice
	billed = frappe.db.sql(
		"""
		SELECT u.visit_id FROM `tabBahmni Unbilled Visit` u
		WHERE EXISTS (
			SELECT 1 FROM `tabOdoo Invoice Log` oi
			WHERE oi.patient_id = u.patient_id
				AND oi.invoice_date BETWEEN u.date_of_visit AND IFNULL(u.date_of_discharge, u.date_of_visit)
		)
		""",
		pluck=True,
	)
	for visit_id in billed:
		values = frappe.db.get_value(UNBILLED_VISIT, visit_id, list(UNBILLED_FIELDS), as_dict=True)
		if not frappe.db.exists("Bahmni Patient Visit Log", visit_id):
			_upsert_log("Bahmni Patient Visit Log", visit_id, dict(values))
		frappe.delete_doc(UNBILLED_VISIT, visit_id, ignore_permissions=True, force=True)
	return len(billed)


BILL_ONLY_SOURCE = "Bill Only"
BILL_ONLY_DIAGNOSIS = "Pharmacy"


def create_bill_only_visits(url, token, settings):
	"""A patient who only came for medicine has an Odoo bill but no Bahmni
	visit, so the bill can't be matched to a visit (and never becomes a
	claim). For each such patient + bill date, an OP visit is made here
	from the bill itself:
	  - OP/IP ID = the day's first bill number (Odoo's own number, so staff
	    can find it there) — several bills on one day share one visit
	  - Visit type OPD, visit date = discharge date = bill date
	  - Registration status, age, gender and address from the patient's
	    Bahmni registration (Patient Details Query), not from any visit
	  - Diagnosis "Pharmacy", Source "Bill Only"
	The normal matching then pairs the bill with this visit by patient ID
	and date, like any other visit. Runs after both syncs, so a real
	Bahmni visit always gets the first chance to match."""
	# Only bills dated inside the window this same run fetched from Bahmni:
	# for those dates every real visit is already in the log. For older
	# dates a real visit may simply never have been fetched, and an OP visit
	# made then would be wrong. (A one-time run with "Sync From Date" set
	# covers older bills.)
	start = _sync_from_date(settings)
	if settings.sync_start_date:
		start = max(start, getdate(settings.sync_start_date))
	groups = frappe.db.sql(
		"""
		SELECT oi.patient_id, oi.invoice_date, MIN(oi.invoice_name) AS first_invoice,
			MAX(oi.bahmni_registration_status) AS registration_status
		FROM `tabOdoo Invoice Log` oi
		WHERE IFNULL(oi.patient_id, '') <> ''
			AND oi.discount_method IS NOT NULL AND oi.discount_method <> 'none'
			AND IFNULL(oi.fully_returned, 0) = 0
			AND oi.invoice_date >= %(start)s
			AND NOT EXISTS (
				SELECT 1 FROM `tabBahmni Patient Visit Log` v
				WHERE v.patient_id = oi.patient_id
					AND (
						oi.invoice_date BETWEEN v.date_of_visit AND IFNULL(v.date_of_discharge, v.date_of_visit)
						-- a patient still admitted: their bills belong to that visit
						OR (v.visit_status = 'Active' AND v.date_of_visit <= oi.invoice_date)
					)
			)
		GROUP BY oi.patient_id, oi.invoice_date
		""",
		{"start": start},
		as_dict=True,
	)
	if not groups:
		return 0

	patients = fetch_bahmni_patients(url, token, settings, [g.patient_id for g in groups])
	created = 0
	for g in groups:
		if frappe.db.exists("Bahmni Patient Visit Log", g.first_invoice):
			continue
		patient = patients.get(g.patient_id) or {}
		doc = frappe.new_doc("Bahmni Patient Visit Log")
		doc.update(
			_sanitize_for_doctype(
				"Bahmni Patient Visit Log",
				{
					"visit_id": g.first_invoice,
					"patient_id": g.patient_id,
					"patient_name": patient.get("patient_name"),
					"source": BILL_ONLY_SOURCE,
					"treatment_category": "OPD",
					"date_of_visit": g.invoice_date,
					"date_of_discharge": g.invoice_date,
					"visit_status": "Closed",
					"registration_status": patient.get("registration_status") or g.registration_status,
					"age": patient.get("age"),
					"gender": patient.get("gender"),
					"district": patient.get("district"),
					"state": patient.get("state"),
					"diagnosis": BILL_ONLY_DIAGNOSIS,
				},
			)
		)
		doc.insert(ignore_permissions=True)
		created += 1
	return created


def refresh_bill_only_patients(url, token, settings, changes=None):
	"""Bill Only visits are made once and never fetched from Bahmni again
	(there's no Bahmni visit behind them), so their patient details — name,
	gender, address, registration status — are re-read from the patient's
	Bahmni registration on every run; any change is applied like an edit to
	a real visit. Age is left as it was when the visit was made."""
	visits = frappe.get_all(
		"Bahmni Patient Visit Log",
		filters={"source": BILL_ONLY_SOURCE},
		fields=["name", "patient_id"],
	)
	if not visits:
		return 0
	patients = fetch_bahmni_patients(url, token, settings, [v.patient_id for v in visits])
	updated = 0
	for v in visits:
		patient = patients.get(v.patient_id)
		if not patient:
			continue
		values = {
			f: patient.get(f) for f in PATIENT_FIELDS if f != "age" and patient.get(f) not in (None, "")
		}
		result, changed = _upsert_log("Bahmni Patient Visit Log", v.name, values)
		updated += result == "updated"
		_note_visit_change(changes, v.name, v.patient_id, changed)
	return updated


def refresh_bill_split_for_status_changes(settings, changes):
	"""A patient's registration status (Tribal / Non-Tribal) changed in
	Bahmni: their bills take the new status and the Network Hospital /
	hospital / donor split is worked out again (the Tribal top-up depends
	on it)."""
	if not changes or not changes.status_patients:
		return 0
	bills = frappe.get_all(
		"Odoo Invoice Log",
		filters={"patient_id": ["in", list(changes.status_patients)]},
		fields=[
			"name",
			"patient_id",
			"total_bill",
			"patient_contribution",
			"discount_amount",
			"discount_account_head",
		],
	)
	updated = 0
	for bill in bills:
		status = frappe.db.get_value(
			"Bahmni Patient Visit Log",
			{"patient_id": bill.patient_id, "registration_status": ["is", "set"]},
			"registration_status",
			order_by="modified desc",
		)
		account_head = (bill.discount_account_head or "").strip()
		is_tribal = (status or "").strip().lower() == "tribal"
		values = {"bahmni_registration_status": status}
		values.update(
			_calculate_contribution_split(
				settings, bill, flt(bill.total_bill), flt(bill.patient_contribution), account_head, is_tribal
			)
		)
		_result, changed = _upsert_log("Odoo Invoice Log", bill.name, values)
		if changed:
			updated += 1
			changes.bills.add(bill.name)
	return updated


def remove_superseded_bill_only_visits():
	"""If a real Bahmni visit for the same patient and date turns up later
	(e.g. it was entered late), the Bill Only visit made in its place is
	removed so the bill isn't counted against two visits. A claim already
	made from it stays (its bill is already marked as claimed)."""
	names = frappe.db.sql(
		"""
		SELECT b.name FROM `tabBahmni Patient Visit Log` b
		WHERE b.source = %(bill_only)s
			AND EXISTS (
				SELECT 1 FROM `tabBahmni Patient Visit Log` v
				WHERE v.patient_id = b.patient_id
					AND IFNULL(v.source, 'Bahmni') <> %(bill_only)s
					AND (
						b.date_of_visit BETWEEN v.date_of_visit AND IFNULL(v.date_of_discharge, v.date_of_visit)
						OR (v.visit_status = 'Active' AND v.date_of_visit <= b.date_of_visit)
					)
			)
		""",
		{"bill_only": BILL_ONLY_SOURCE},
		pluck=True,
	)
	for name in names:
		frappe.delete_doc("Bahmni Patient Visit Log", name, ignore_permissions=True, force=True)
	return len(names)


def _other_donor_for_account_head(account_head):
	"""Looks up the Other Donor Name list for a record whose Discount
	Account Head matches this invoice's account head. Returns that
	donor's name, or None if this account head isn't any configured
	donor's — add a new donor there, not here, when a new one appears."""
	if not account_head:
		return None
	return frappe.db.get_value("Other Donor Name", {"discount_account_head": account_head}, "name")


def _standard_nwp_split(settings, row, total_bill, patient_contribution, account_head, is_tribal):
	"""Sittilingi's rule: NWP covers whatever's left after the patient's
	share and the hospital's Tribal-only top-up, for bills posted to
	THIS hospital's own NWP Discount Account Head (Contribution tab).
	Any other account head either belongs to a donor in the Other Donor
	Name list, or — if none matches — the hospital carries the whole
	discount itself."""
	is_nwp_bill = bool(account_head) and account_head == (settings.nwp_discount_account_head or "").strip()
	other_donor_name = _other_donor_for_account_head(account_head) if not is_nwp_bill else None

	result = {
		"hospital_additional_contribution": 0,
		"nwp_contribution": 0,
		"other_donor_contribution": 0,
		"other_donor_name": None,
	}

	if is_nwp_bill:
		tribal_rate = (flt(settings.tribal_hospital_contribution_rate) or 0) / 100
		hospital_additional_contribution = flt(total_bill * tribal_rate, 2) if is_tribal else 0
		result["hospital_additional_contribution"] = hospital_additional_contribution
		result["nwp_contribution"] = flt(
			total_bill - patient_contribution - hospital_additional_contribution, 2
		)
	elif other_donor_name:
		result["other_donor_contribution"] = flt(row.get("discount_amount"))
		result["other_donor_name"] = other_donor_name
	elif account_head:
		# No scheme-specific split is defined for this account head yet,
		# so the hospital is treated as carrying the whole discount itself.
		result["hospital_additional_contribution"] = flt(row.get("discount_amount"))
	# no account head at all (shouldn't happen now that "none"-method
	# invoices are excluded from the sync) — all three stay 0.

	return result


# Registry for the "Contribution Logic" select on HMIS Sync Settings — a
# hospital needing a genuinely different formula gets a NEW function and
# a new key here, never by editing an existing hospital's function.
CONTRIBUTION_SPLIT_LOGIC = {
	"Standard NWP Split": _standard_nwp_split,
}


def _calculate_contribution_split(settings, row, total_bill, patient_contribution, account_head, is_tribal):
	logic_name = settings.contribution_logic or "Standard NWP Split"
	fn = CONTRIBUTION_SPLIT_LOGIC.get(logic_name)
	if not fn:
		frappe.throw(f"{settings.hospital_name}: unknown Contribution Logic '{logic_name}'.")
	return fn(settings, row, total_bill, patient_contribution, account_head, is_tribal)


def sync_odoo_returns(url, token, settings):
	"""Lands Odoo returns (credit notes) in Odoo Return Log. A return made
	against a bill is taken off that bill (see _net_of_returns); a medicine
	return not linked to any bill is only shown on Visit & Invoice Details.
	Returns (fetched, created, updated, bills the changed returns belong to)."""
	query = _odoo_return_query(settings)
	if not query:
		return 0, 0, 0, set()
	db_id = _get_db_id(url, token, settings.invoice_database)
	rows = _native_query(url, token, db_id, query)
	created = updated = 0
	affected_bills = set()
	for row in rows:
		name = row.get("return_name")
		if not name or name == "/" or not row.get("patient_id"):
			continue  # a draft return has no number yet; no patient = nothing to match
		if _before_sync_start(settings, row.get("return_date")):
			continue
		values = _sanitize_for_doctype("Odoo Return Log", row)
		before = frappe.db.get_value("Odoo Return Log", name, "against_invoice")
		result, _changed = _upsert_log("Odoo Return Log", name, values)
		created += result == "created"
		updated += result == "updated"
		if result != "unchanged":
			# the bill it is against now, and the one it was against before
			affected_bills.update(b for b in (row.get("against_invoice"), before) if b)
	return len(rows), created, updated, affected_bills


def _returns_by_bill(bill_names):
	"""{bill: returns made against it} — only returns still standing in Odoo
	(a cancelled return gives the money back to the bill)."""
	bill_names = [b for b in bill_names if b]
	if not bill_names:
		return {}
	rows = frappe.db.sql(
		"""
		SELECT against_invoice, SUM(total_amount) AS amount, SUM(discount_amount) AS discount,
			GROUP_CONCAT(
				CONCAT(return_name, IF(IFNULL(reason, '') = '', '', CONCAT(' - ', reason)))
				ORDER BY return_date SEPARATOR '\n'
			) AS reference
		FROM `tabOdoo Return Log`
		WHERE against_invoice IN %(bills)s AND IFNULL(state, 'posted') = 'posted'
		GROUP BY against_invoice
		""",
		{"bills": bill_names},
		as_dict=True,
	)
	return {r.against_invoice: r for r in rows}


def _net_of_returns(row, returned):
	"""Takes the returns made against a bill off its amounts. row carries the
	bill's own (gross) total_bill and discount_amount from Odoo; afterwards
	they are what is left once the returns are taken off."""
	amount = flt(returned.amount) if returned else 0
	discount = flt(returned.discount) if returned else 0
	total_bill = max(flt(row.get("total_bill")) - amount, 0)
	discount_amount = max(flt(row.get("discount_amount")) - discount, 0)
	row.update(
		{
			"returned_amount": amount,
			"returned_discount": discount,
			"return_reference": returned.reference if returned else None,
			"total_bill": total_bill,
			"discount_amount": discount_amount,
			"invoice_total": flt(total_bill - discount_amount, 2),
			"fully_returned": 1 if amount and total_bill <= 0.005 else 0,
		}
	)
	return row


def _bill_split(settings, row):
	"""Patient share and Network Hospital / hospital / donor split of one
	bill, from its (already net-of-returns) amounts."""
	total_bill = flt(row.get("total_bill"))
	patient_contribution = flt(row.get("invoice_total"))
	account_head = (row.get("discount_account_head") or "").strip()
	is_tribal = (row.get("bahmni_registration_status") or "").strip().lower() == "tribal"
	row["patient_contribution"] = patient_contribution
	row.update(
		_calculate_contribution_split(
			settings, row, total_bill, patient_contribution, account_head, is_tribal
		)
	)
	return row


def apply_returns_to_bills(settings, bill_names, changes=None):
	"""Bills whose returns changed this run but which Odoo didn't send again
	(a return made days after the bill): their amounts and split are worked
	out again from what we stored. The bill's own Odoo amounts are what we
	stored plus what had been taken off before."""
	if not bill_names:
		return 0
	returns = _returns_by_bill(bill_names)
	updated = 0
	for bill in frappe.get_all(
		"Odoo Invoice Log",
		filters={"name": ["in", list(bill_names)]},
		fields=[
			"name",
			"total_bill",
			"discount_amount",
			"returned_amount",
			"returned_discount",
			"discount_account_head",
			"bahmni_registration_status",
		],
	):
		row = frappe._dict(bill)
		row.total_bill = flt(bill.total_bill) + flt(bill.returned_amount)
		row.discount_amount = flt(bill.discount_amount) + flt(bill.returned_discount)
		_bill_split(settings, _net_of_returns(row, returns.get(bill.name)))
		values = {k: row[k] for k in row if k not in ("name",)}
		_result, changed = _upsert_log("Odoo Invoice Log", bill.name, values)
		if changed:
			updated += 1
			if changes is not None:
				changes.bills.add(bill.name)
	return updated


def sync_odoo_invoices(url, token, settings, changes=None):
	"""Lands this curated set of billing fields in Odoo Invoice Log — no
	mapping into Patient Claim Form here. A separate, later step reads
	this log and does that mapping, once the patient-matching field is
	confirmed."""
	fetched = created = updated = 0
	db_id = _get_db_id(url, token, settings.invoice_database)
	rows = _native_query(url, token, db_id, _odoo_invoice_query(settings))
	fetched = len(rows)

	# registration_status lives in the patient source, not the billing
	# source — looked up by patient ID straight from Bahmni (Patient
	# Details Query), so medicine-only patients with no Bahmni visit get
	# their real status too (a blank status means no Tribal top-up).
	bahmni_patients = fetch_bahmni_patients(
		url,
		token,
		settings,
		[r.get("patient_id") for r in rows if not _before_sync_start(settings, r.get("invoice_date"))],
	)

	returns = _returns_by_bill([r.get("invoice_name") for r in rows])
	for row in rows:
		invoice_name = row.get("invoice_name")
		if not invoice_name:
			continue

		# No patient linked to this invoice at all (e.g. a counter/pharmacy
		# sale with no registered patient) — nothing to match it to, so skip.
		if not row.get("patient_id"):
			continue

		if _before_sync_start(settings, row.get("invoice_date")):
			continue

		patient = bahmni_patients.get(row.get("patient_id")) or {}
		row["bahmni_registration_status"] = patient.get("registration_status") or frappe.db.get_value(
			# Fallback when the Patient Details Query isn't set for this
			# hospital, or didn't find the patient: the latest Bahmni
			# Patient Visit Log row already synced for them.
			"Bahmni Patient Visit Log",
			{"patient_id": row.get("patient_id")},
			"registration_status",
			order_by="creation desc",
		)

		_bill_split(settings, _net_of_returns(row, returns.get(invoice_name)))

		values = _sanitize_for_doctype("Odoo Invoice Log", row)
		result, changed = _upsert_log("Odoo Invoice Log", invoice_name, values)
		created += result == "created"
		updated += result == "updated"
		if changes is not None and changed:
			changes.bills.add(invoice_name)

	return fetched, created, updated


@frappe.whitelist()
def test_metabase_connection(settings_name: str):
	frappe.only_for("System Manager")
	settings = frappe.get_doc("HMIS Sync Settings", settings_name)

	url, token = _metabase_login(settings)
	lines = ["✅ Logged in to Metabase"]

	try:
		for label, db_name in (
			("Patient Visit Database", settings.patient_visit_database),
			("Invoice Database", settings.invoice_database),
		):
			try:
				_get_db_id(url, token, db_name)
				lines.append(f"✅ {label} ('{db_name}'): found in Metabase")
			except Exception as e:
				lines.append(f"❌ {label} ('{db_name}'): {e}")
	finally:
		_metabase_logout(url, token)

	return "<br>".join(lines)


def _log_run(settings, source, status, fetched=0, created=0, updated=0, error=None):
	frappe.get_doc(
		{
			"doctype": "HMIS Sync Log",
			"hmis_sync_settings": settings.name,
			"source": source,
			"status": status,
			"records_fetched": fetched,
			"records_created": created,
			"records_updated": updated,
			"error_message": error,
		}
	).insert(ignore_permissions=True)
	# Keep what this step did even if a later step (or the job) stops.
	frappe.db.commit()  # nosemgrep


RUN_NOW_JOB_ID = "hmis-sync-run-now::{}"


@frappe.whitelist(methods=["POST"])
def run_now(settings_name: str | None = None):
	"""Queues the sync instead of running it inside the web request: a
	full sync (e.g. Sync From Date set months back) reads thousands of
	bills and visits and takes longer than Frappe Cloud lets a request
	run, so it was cut off with "Request Timed Out" and nothing was
	saved. In the background it has an hour. The person who clicked gets
	a popup with the summary when it finishes; HMIS Sync Log has it too."""
	frappe.only_for("System Manager")
	job = frappe.enqueue(
		_run_now_job,
		queue="long",
		timeout=3600,
		job_id=RUN_NOW_JOB_ID.format(settings_name or "all"),
		deduplicate=True,
		settings_name=settings_name,
		notify_user=frappe.session.user,
	)
	if not job:
		return "A sync for this hospital is already running. You will get a message when it finishes."
	return "Sync started in the background. You will get a message when it finishes (HMIS Sync Log has the details)."


def _run_now_job(settings_name=None, notify_user=None):
	try:
		summary = scheduled_sync(manual=True, settings_name=settings_name)
		title, indicator = "Sync Complete", "green"
	except Exception:
		frappe.db.rollback()
		frappe.log_error(title="HMIS Run Now failed")
		summary = "The sync stopped with an error. See HMIS Sync Log and Error Log."
		title, indicator = "Sync Failed", "red"
	# Save the result before telling the user, so the reloaded form shows it.
	frappe.db.commit()  # nosemgrep
	if notify_user:
		frappe.publish_realtime(
			"hmis_sync_complete",
			{
				"settings_name": settings_name,
				"title": title,
				"indicator": indicator,
				"message": summary or "",
			},
			user=notify_user,
			after_commit=False,
		)


# The automatic sync runs as its own Scheduled Job Type(s), created from the
# HMIS Sync Settings records (see sync_scheduled_jobs): one job per distinct
# schedule, firing at exactly the chosen time. Nothing polls every few
# minutes to ask "is it time yet?".
SCHEDULED_JOB_METHOD = "nwp.nwp.doctype.hmis_sync_settings.hmis_sync_settings.run_scheduled_sync"
SCHEDULED_JOB_ID = "hmis-sync-scheduled"


def _sync_cron(settings):
	if settings.sync_frequency == DAILY_FREQUENCY:
		return daily_cron(settings.sync_time or "02:00:00")
	return interval_cron(settings.poll_interval_minutes)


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
				"scheduled_against": "HMIS Sync Settings",
				"method": SCHEDULED_JOB_METHOD,
			}
		)
		.insert(ignore_permissions=True)
		.name
	)


def sync_scheduled_jobs(exclude=None):
	"""Keeps exactly one Scheduled Job Type per distinct schedule used by an
	enabled hospital, and removes the rest. Safe to call any number of
	times; writes nothing when the jobs already match. Runs on every
	settings save or delete, after every migrate, and hourly as a
	self-check."""
	wanted = set()
	for name in frappe.get_all("HMIS Sync Settings", filters={"enable_hmis_sync": 1}, pluck="name"):
		if name != exclude:
			wanted.add(_sync_cron(frappe.get_doc("HMIS Sync Settings", name)))

	existing = frappe.get_all(
		"Scheduled Job Type",
		filters={"method": SCHEDULED_JOB_METHOD},
		fields=["name", "frequency", "cron_format"],
	)
	have = set()
	for job in existing:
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


def run_scheduled_sync():
	"""What the scheduled job calls. Hands the sync to the long queue (up to
	an hour), since the scheduler's default queue stops a job after 5
	minutes and a sync can take longer."""
	frappe.enqueue(
		scheduled_sync,
		queue="long",
		timeout=3600,
		job_id=SCHEDULED_JOB_ID,
		deduplicate=True,
		scheduled=True,
	)


def _is_due(settings, now=None):
	"""A hospital is due when its own schedule has fired since its last
	scheduled run. Only scheduled runs count: a Run Now (for example just
	after midnight) never makes the day's scheduled sync skip."""
	if not settings.last_scheduled_run_at:
		return True
	now = now or now_datetime()
	last_fire = croniter(_sync_cron(settings), now).get_prev(datetime)
	return get_datetime(settings.last_scheduled_run_at) < last_fire


def scheduled_sync(manual=False, settings_name=None, scheduled=False):
	"""Background scheduler tick (hooks.py, manual=False): runs every
	enabled hospital whose own Sync Frequency says it's time, one
	independently of the next — one hospital's failure doesn't block
	another's. A manual "Run Now" (manual=True) either runs one specific
	hospital (settings_name given, from that hospital's own form) or
	every enabled hospital right now, ignoring each one's own timing."""
	if settings_name:
		candidates = [frappe.get_doc("HMIS Sync Settings", settings_name)]
	else:
		candidates = _active_settings()

	if not manual and not scheduled:
		# Only Run Now (manual) and run_scheduled_sync (scheduled) start a
		# sync. A leftover call from the old every-15-minutes hooks.py job,
		# firing during a deploy before migrate removes it, does nothing.
		return None

	summaries = []
	for settings in candidates:
		if not manual:
			if not _is_due(settings):
				continue
			settings.db_set("last_scheduled_run_at", now_datetime())
			frappe.db.commit()  # nosemgrep
		summaries.append(f"<b>{settings.hospital_name}</b><br>{_run_sync_for(settings)}")

	if not summaries:
		return None
	return "<br><br>".join(summaries)


def _run_sync_for(settings):
	try:
		url, token = _metabase_login(settings)
	except Exception:
		error = frappe.get_traceback()
		_log_run(settings, "Bahmni", "Failed", error=error)
		_notify_failure(settings, "Metabase login", error)
		settings.db_set("last_run_at", now_datetime())
		settings.db_set("last_run_status", "Metabase login FAILED — see HMIS Sync Log")
		# Keep the failure status even if the caller rolls back.
		frappe.db.commit()  # nosemgrep
		return "Metabase login FAILED — see HMIS Sync Log"

	# Order matters: bills first, so a Bahmni visit whose bill arrives in
	# this same run can land now (a visit is only synced once its bill
	# exists); then visits; and only then the Bill Only visits, for bills
	# that still have no real visit.
	summary_lines = []
	odoo_ok = bahmni_ok = False
	changes = new_changes()
	# Returns before bills: a bill fetched now is netted against its returns
	# straight away. (Both use the Odoo watermark, which moves only after
	# the bills have synced.)
	return_bills = set()
	try:
		fetched, created, updated, return_bills = sync_odoo_returns(url, token, settings)
		if (settings.get("return_query") or "").strip():
			_log_run(settings, "Odoo Returns", "Success", fetched, created, updated)
			summary_lines.append(f"Odoo Return Log: {fetched} fetched, {created} created, {updated} updated")
	except Exception:
		error = frappe.get_traceback()
		_log_run(settings, "Odoo Returns", "Failed", error=error)
		summary_lines.append("Odoo Return Log: FAILED — see HMIS Sync Log")
		_notify_failure(settings, "Odoo Return Log", error)

	try:
		fetched, created, updated = sync_odoo_invoices(url, token, settings, changes)
		updated += apply_returns_to_bills(settings, return_bills, changes)
		_log_run(settings, "Odoo", "Success", fetched, created, updated)
		summary_lines.append(f"Odoo Invoice Log: {fetched} fetched, {created} created, {updated} updated")
		settings.db_set("last_odoo_sync_on", now_datetime())
		odoo_ok = True
	except Exception:
		error = frappe.get_traceback()
		_log_run(settings, "Odoo", "Failed", error=error)
		summary_lines.append("Odoo Invoice Log: FAILED — see HMIS Sync Log")
		_notify_failure(settings, "Odoo Invoice Log", error)

	try:
		fetched, created, updated = sync_bahmni_patient_visits(url, token, settings, changes)
		_log_run(settings, "Bahmni", "Success", fetched, created, updated)
		summary_lines.append(
			f"Bahmni Patient Visit Log: {fetched} fetched, {created} created, {updated} updated"
		)
		settings.db_set("last_bahmni_sync_on", now_datetime())
		bahmni_ok = True
	except Exception:
		error = frappe.get_traceback()
		_log_run(settings, "Bahmni", "Failed", error=error)
		summary_lines.append("Bahmni Patient Visit Log: FAILED — see HMIS Sync Log")
		_notify_failure(settings, "Bahmni Patient Visit Log", error)

	try:
		removed = remove_superseded_bill_only_visits()
		# Only when both syncs worked — otherwise a real visit may simply
		# not have arrived yet, and a Bill Only visit would be made wrongly.
		created = create_bill_only_visits(url, token, settings) if (odoo_ok and bahmni_ok) else 0
		refreshed = refresh_bill_only_patients(url, token, settings, changes)
		_log_run(settings, "Bill Only Visits", "Success", created=created, updated=removed + refreshed)
		summary_lines.append(
			f"Bill Only visits: {created} created, {removed} replaced by a real Bahmni visit, "
			f"{refreshed} updated from Bahmni registration"
		)
	except Exception:
		error = frappe.get_traceback()
		_log_run(settings, "Bill Only Visits", "Failed", error=error)
		summary_lines.append("Bill Only visits: FAILED — see HMIS Sync Log")
		_notify_failure(settings, "Bill Only visits", error)
	finally:
		_metabase_logout(url, token)

	try:
		from nwp.nwp.page.visit_invoice_details.visit_invoice_details import map_synced_records

		organization = frappe.db.get_value(
			"Hospital With Organization", settings.hospital_name, "organization"
		)
		refresh_bill_split_for_status_changes(settings, changes)
		result = map_synced_records(settings.hospital_name, organization, changes)
		_log_run(
			settings,
			"Mapping",
			"Success",
			created=result.claims_created,
			updated=result.claims_updated + result.registrations_updated,
		)
		summary_lines.append(
			f"Claims (one per bill): {result.claims_created} created, {result.claims_updated} updated"
			+ (f", {result.claims_reopened} reopened" if result.claims_reopened else "")
			+ f" | Registrations: {result.registrations_updated} updated"
			+ (f", {len(result.errors)} could not be saved — see HMIS Sync Log" if result.errors else "")
		)
		if result.errors:
			_log_run(settings, "Mapping", "Failed", error="\n\n".join(result.errors)[:10000])
	except Exception:
		error = frappe.get_traceback()
		_log_run(settings, "Mapping", "Failed", error=error)
		summary_lines.append("Patient Registration / Claim Form mapping: FAILED — see HMIS Sync Log")
		_notify_failure(settings, "Patient Registration / Claim Form mapping", error)

	settings.db_set("is_first_run", 0)
	settings.db_set("last_run_at", now_datetime())
	settings.db_set("last_run_status", " | ".join(summary_lines))
	# A sync can run for many minutes; save its result as soon as it ends.
	frappe.db.commit()  # nosemgrep
	return "<br>".join(summary_lines)


def _notify_failure(settings, source, error):
	if not settings.send_email_on_failure or not settings.failure_email_recipient:
		return
	frappe.sendmail(
		recipients=[settings.failure_email_recipient],
		subject=f"NWP HMIS Sync Failed — {settings.hospital_name} — {source}",
		message=f"<pre>{frappe.utils.escape_html(error)}</pre>",
	)
