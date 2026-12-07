# Sync and integrations

This is the most complex part of the app. There are three separate integrations:

| # | Integration | Direction | Runs on |
|---|---|---|---|
| 1 | HMIS sync | Bahmni/Odoo (through Metabase) → org site | Org site, scheduled |
| 2 | HMIS REST API | Hospital system → org site | Org site, called by the hospital |
| 3 | Org → central sync | Org site → central site | Org site pushes, central receives |

```mermaid
flowchart LR
    subgraph Hospital
      BAH["Bahmni (OpenMRS DB)"]
      ODO["Odoo DB"]
      MB["Metabase"]
      HIS["Other HMIS"]
      BAH --> MB
      ODO --> MB
    end
    subgraph ORG["Org site"]
      VL["Bahmni Patient Visit Log"]
      IL["Odoo Invoice Log<br/>(+ Odoo Return Log)"]
      PR["Patient Registration"]
      CF["Patient Claim Form"]
      DEL["Org Sync Deletion"]
    end
    subgraph CEN["Central site"]
      RCV["receive_record"]
      CDL["Central Sync Deletion Log"]
      ST["Org Sync Status Summary / Detail"]
      QF["Claim Quality Flag"]
    end
    MB -- "SQL via REST, every 15 min" --> VL
    MB -- "SQL via REST" --> IL
    VL --> PR
    IL --> CF
    HIS -- "REST API, token" --> PR
    HIS -- "REST API, token" --> CF
    CF -- "approved only" --> RCV
    PR -- "linked to approved claims" --> RCV
    DEL --> CDL
    ORG -- "status report" --> ST
    RCV --> QF
```

---

## 1. HMIS sync (Bahmni and Odoo through Metabase)

Code: `nwp/nwp/doctype/hmis_sync_settings/hmis_sync_settings.py`. Mapping:
`nwp/nwp/page/visit_invoice_details/visit_invoice_details.py`.

### Configuration

One **HMIS Sync Settings** record per hospital (System Manager only):

| Field(s) | Meaning |
|---|---|
| `hospital_name`, `hmis_name` | Which hospital and which HMIS |
| `enable_hmis_sync` | On/off |
| `sync_frequency`, `poll_interval_minutes`, `sync_time` | "Every N Minutes" (minimum 15) or "Daily At A Specific Time" |
| `metabase_url`, `metabase_email`, `metabase_password` | Metabase login |
| `patient_visit_database`, `patient_visit_query` | Bahmni query (default database `openmrs`). SQL with a `{from_date}` placeholder. |
| `patient_details_query` | Bahmni registration details (age, gender, address, registration status), used for Bill Only visits |
| `invoice_database`, `invoice_query` | Odoo bills query (default database `Odoo`) |
| `return_query` | Odoo returns (credit notes) query. Optional. |
| `sync_days` / `sync_from_date` | How far back to read (default 3 days) |
| `sync_start_date` | Nothing dated before this is ever brought in |
| `contribution_logic` | Currently "Standard NWP Split" |
| `nwp_discount_account_head` | Odoo account that means "APF paid this discount" |
| `tribal_hospital_contribution_rate` | Extra hospital share for tribal patients (default 20 %) |
| `send_email_on_failure`, `failure_email_recipient` | Failure alerts |

Buttons on the form: **Test Connection**, **Preview Patient Visits**, **Preview Invoices**, **Run Now**.

### When it runs

`hooks.py` runs `scheduled_sync` every 15 minutes. For each enabled hospital it checks
`_should_run_now` against that hospital's own frequency. A failure at one hospital does not stop
the others.

### What one run does (`_run_sync_for`)

The order matters: returns first, then bills, then visits, then Bill Only visits, then mapping.

1. Log in to Metabase (`POST /api/session`) and run native SQL through `POST /api/dataset`.
2. **Returns** → `Odoo Return Log` (`sync_odoo_returns`). A return (credit note) against a bill
   reduces that bill. A bill returned in full sets its claim to **Rejected** with a note; claims are
   never deleted.
3. **Bills** → `Odoo Invoice Log` (`sync_odoo_invoices`), netted against their returns. The bill
   split is worked out by `_standard_nwp_split`:

   | Discount account head is… | Result |
   |---|---|
   | the hospital's `nwp_discount_account_head` | APF pays: `nwp_contribution = total − patient − hospital additional`. For tribal patients the hospital adds `tribal rate × total`. |
   | an `Other Donor Name.discount_account_head` | That donor pays the discount |
   | anything else | The hospital carries the discount |

   To add a new formula, add an entry to the `CONTRIBUTION_SPLIT_LOGIC` registry.
4. **Visits** → `Bahmni Patient Visit Log` (keyed by `visit_id`). Only visits that have a matching
   bill are kept.
5. **Bill Only visits** (`create_bill_only_visits`). A patient who only came for medicine has an
   Odoo bill but no Bahmni visit. For each such patient and bill date an OP visit is made from the
   bill (visit ID = the day's first bill number, diagnosis "Pharmacy", source "Bill Only"), with
   age, gender and address from the Patient Details Query. This runs only when both the bill and
   visit syncs succeeded. If a real Bahmni visit arrives later, it replaces the Bill Only visit
   (`remove_superseded_bill_only_visits`).
6. **Mapping** (`map_synced_records`):
   - each unmapped visit → find or create a **Patient Registration** by `patient_id`;
   - each unmapped bill that matches a visit (bill date inside the visit dates; on a same-day
     OPD/IPD clash the IPD visit wins) → create a **Patient Claim Form**. OPD/IPD map to
     Out/In Patient Service. APF path if `nwp_contribution > 0`, otherwise other donor;
   - **edits made in the HMIS after an earlier sync** are fetched again and update the existing
     registrations and claims.
7. Write an **HMIS Sync Log** row per step (Odoo Returns / Odoo / Bahmni / Bill Only Visits /
   Mapping) and email on failure. A failure in one step does not stop the others.

### Where to look when something is wrong

- **HMIS Sync Log**: one row per source per run.
- **Visit & Invoice Details** page: counts, bill summary, discount by account head, and the visits and bills table with **All / Needs review / Returns** tabs. Returns show as minus rows. Excel export.
- Reports **Daily Sync Summary** and **Visit Invoice Matching**.

---

## 2. HMIS REST API

Code: `nwp/api/patient_registration_claim.py`. For hospitals that want to push data into an org site.

### Endpoints

| Method | URL | Upsert key |
|---|---|---|
| POST | `/api/method/nwp.api.patient_registration_claim.patient_registration` | `patient_id` + `hospital_name` |
| POST | `/api/method/nwp.api.patient_registration_claim.patient_claim_form` | `prid` + `date_of_visit` |

### Authentication and access

- Header `Authorization: token <api_key>:<api_secret>`.
- **System Manager**: any hospital.
- Role **`NWP HMIS API`**: only the hospitals in the user's **User Permission** records on
  `Hospital With Organization`. This role is not shipped as a fixture; create it by hand.
- Anyone else: 403.
- Records are saved with `ignore_permissions`, so the API user needs no DocType permissions and
  cannot use the key on `/api/resource`.

### Validation

**Registration.** Required: `patient_id`, `hospital_name`, `name1`, `age`, `gender`, `district`,
`state`. Age 0–120, 6-digit pincode, text ≤ 140 characters, the district must belong to the state.

**Claim.** Required: `prid`, `date_of_visit`, `type_of_service`, `treatment_category`,
`treating_doctor_name`, `final_diagnosis`, `total_actual_final_bill_in_rs`, `invoice_number`.

- Dates are `YYYY-MM-DD`; the visit is not in the future; discharge ≥ visit; discharge is required for In Patient Service.
- Amounts are whole numbers ≥ 0; `invoice_number` is digits only.
- Patient + additional hospital contribution ≤ total bill.
- Contribution amounts are **calculated by the server**, not accepted from the caller.
- `service_and_rate` rows must be agreed services of the patient's hospital.
- A claim whose approval status is no longer "Pending for approval" cannot be changed (409 `CLAIM_LOCKED`).

### Responses

| Code | When |
|---|---|
| 201 / 200 | Created / updated: `{status_code, status, action: "created" \| "updated", ...}` |
| 403 | Not allowed for this hospital |
| 404 `PATIENT_NOT_FOUND` | Unknown PRID, or a PRID of another hospital |
| 409 `CLAIM_LOCKED` / `BUSY` | Claim already processed / another request for the same patient is running |
| 422 | Validation failed: `errors: [{field, message}]` |

A MariaDB `GET_LOCK` per patient or visit prevents two requests from creating duplicates.

---

## 3. Org → central sync

Each organization's site pushes its approved data to the APF central site over HTTP.

### Org side (sending)

Code: `nwp/nwp/doctype/org_sync_settings/org_sync_settings.py`.

**Org Sync Settings** (single DocType):

| Field | Meaning |
|---|---|
| `is_central_site` | Leave **off** on an org site |
| `enable_sync` | On/off |
| `sync_frequency`, `poll_interval_minutes`, `sync_time` | Default: daily at 05:00. Interval must be one of 15, 20, 30, 60, 120, 180, 240, 360, 480, 720, 1440 minutes. |
| `central_url`, `api_key`, `api_secret` | Where to push and as whom |
| `excluded_registration_fields`, `excluded_claim_fields` | Fields this organization does not want to share. `patient_id`, `organization` and `approval_status` are always sent. |
| `alert_email`, `failure_alert_threshold` | Email after N failed runs in a row (default 3) |

**How the schedule works.** Saving the settings creates or updates a **Scheduled Job Type** for
`run_scheduled_push` with a cron built from the settings (`sync_scheduled_job`). It is re-checked
on save, after every migrate and every hour. The push runs on the **long** queue as one
deduplicated job (`nwp_org_sync_push`), so you need a long-queue worker running.

**What is sent, in order** (`push_approved_records`):

| # | What | Rule |
|---|---|---|
| 1 | Patient Registrations | Only those linked to an approved, not-yet-pushed claim. Assessment answers are never sent. |
| 2 | Patient Claim Forms | Approved and not yet pushed. Skipped if the registration failed. Includes `service_and_rate` rows and the prescription and final-bill files. |
| 3 | Network Hospital Budgets | Not yet pushed |
| 4 | Budget Disbursements | Not yet pushed |
| 5 | Deletions | From the `Org Sync Deletion` queue |
| 6 | Status report | Counts and up to 300 pending/failed rows with reasons |

**Change tracking.**
- `doc_events` `on_update` (`mark_*_dirty`): if a shared field changes on a record that was
  already pushed, `pushed_to_central` goes back to 0 and it is sent again.
- `doc_events` `on_trash` (`log_deletion_for_sync`): deleting a record that was already pushed
  adds a row to `Org Sync Deletion`.
- Changing `central_url` or `api_key` marks **everything** as not pushed, so the new central site
  gets a full copy.

**How one record is sent** (`_push`):
1. Check that the attached files really exist. If not, the claim fails before anything is sent.
2. `POST {central_url}/api/method/nwp.api.org_sync.receive_record` with JSON.
3. Up to 3 attempts. On HTTP 417, wait 2 seconds and retry. Other HTTP errors fail immediately.
4. Files are then uploaded with the standard `upload_file` and linked with `frappe.client.set_value`.
5. On success: `pushed_to_central = 1`, `central_pushed_at` set. On failure: the message is saved
   in `central_push_error`.

Every run writes an **Org Sync Log** row (Success / Partial Failure / Failed).

**Manual tools (System Manager):** **Run Now**, and **Retry Failed Records (Slowly)**, which
retries failed registrations and claims one every 5 seconds.

### Central side (receiving)

Code: `nwp/api/org_sync.py`. Three POST endpoints, called with the token of a central API user.

| Endpoint | What it does |
|---|---|
| `receive_record` | Creates or updates a registration, claim, budget or disbursement |
| `delete_record` | Deletes central's copy and writes a **Central Sync Deletion Log** row (with amounts) |
| `report_sync_status` | Stores the org's own counts in **Org Sync Status Summary / Detail** |

How `receive_record` works:
- **Which organization?** Found from the API user through **Sync Partner Organization**
  (`api_user`). It is never taken from the request body.
- **Missing masters** (state, district, organization, hospital, doctor, type of service, donor,
  financial year and so on) are created automatically. If a new name is ≥ 84 % similar to an
  existing one, a **Master Data Duplicate Flag** is raised for review.
- **Claims** find their registration on central through `source_org` + `source_prid`. If the
  registration has not arrived yet, the claim is refused and retried on the next run.
- **Matching** is by `source_org` + `source_name`. If there is no match, it tries a natural key
  against records with no `source_org` (data imported by hand before sync existed).

### Central Sync Status page

Desk page `central-sync-status`. It shows a different view depending on `is_central_site`.

| On an org site | On the central site |
|---|---|
| Sent / failed / pending per DocType, and why | Records received, by organization, hospital and date |
| Last 10 runs and what each sent | Each organization's own reported totals |
| Deletions queued and sent | Deletions with amounts before and after |
| Exactly which fields leave the site | Data-quality review (below) |

### Data-quality checks (central only)

Code: `nwp/nwp/doctype/claim_quality_flag/claim_quality_flag.py`. Runs daily at 03:00, or with
**Recompute Now**. Does nothing unless `is_central_site` is on.

| Check | Raised when |
|---|---|
| Too Many Subsidies | More than 5 approved claims for the same patient at the same hospital |
| Duplicate Invoice Number | The same invoice number on more than one claim at a hospital |
| Same Patient Same Visit | Same patient, hospital and visit date on more than one claim, where APF paid or bill amounts repeat |
| Approved Missing Document | Approved without the final bill (skipped for hospitals that don't share files at all) |

Review statuses: Open, Resolved, Ignored, Ask Hospital, Suspected Fraud. A reviewer's status and
note are never overwritten by a recompute.

Levels: **High** = APF paid and there is more than one open problem; **Medium** = APF paid, one
problem; **Low** = APF paid nothing.
