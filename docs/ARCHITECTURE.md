# Architecture

## Stack

- Frappe v16 app, Python 3.14, MariaDB.
- UI is plain Frappe Desk: DocType forms, workspaces and four custom Desk pages. There is no Vue app.
- One module: `NWP` (`nwp/modules.txt`).

## Folder layout

```
nwp/
├── hooks.py                 # app config: fixtures, doc events, scheduler (see below)
├── install.py               # after_install: turns on NWP Settings.use_nwp_agreed_rate_model
├── patches.txt / patches/   # data migrations run by bench migrate
├── fixtures/                # roles, statuses, assessment questions, number cards, workspace sidebar
├── api/
│   ├── patient_registration_claim.py   # HMIS REST API (hospital → org site)
│   ├── org_sync.py                     # central-side endpoints (org site → central)
│   └── permission.py                   # app-switcher permission
├── public/js/workspace_nav_fix.js      # fixes sidebar links under v16 /desk/nwp/<slug> routes
└── nwp/
    ├── doctype/             # 51 DocTypes
    ├── page/                # nwp_dashboard, central_sync_status, claim_quality_checks, visit_invoice_details
    ├── report/              # 3 query reports
    └── workspace/           # Network Hospital, Master, Budget Summary, View Dashboard
```

## DocTypes

No DocType is submittable.

### Core

| DocType | Naming | Purpose |
|---|---|---|
| Patient Registration | `PID-.###` | Patient identity and assessment score. One per patient for life. |
| Patient Claim Form | `PCID-.###` | One subsidised visit and how the bill is split. Approval lives here. |
| Network Hospital Budget | autoincrement | Approved grant per organization/hospital and financial year |
| Budget Disbursement | autoincrement | Money paid out |
| Hospital Registrations | autoincrement | Hospital profile: beds, NABH, PMJAY, finances, agreed method for subsidy |
| NWP Settings (single) | — | `use_nwp_agreed_rate_model` |

### Masters

| DocType | Notes |
|---|---|
| Organization Name | Partner organization |
| Hospital With Organization | Hospital, linked to its organization |
| Type of service | Must contain "In Patient Service" and "Out Patient Service" exactly |
| Department, Doctor, Approver, Assessed By, Verified By | Simple name lists |
| Approve Status, Document Status | Claim statuses. Defaults come from fixtures. |
| Other Donor Name | Non-APF funder. `discount_account_head` is used by HMIS sync. |
| Financial Year, State List, District List | |
| Service List and Rates (`SLR-.###`), List of Service | Agreed services and rates per hospital, with history |
| Assessment Question, Assessment Question Option | The scorecard. Options carry a score. |
| HMIS Name | Name of a hospital system, e.g. Bahmni |

### Sync

| DocType | Site | Purpose |
|---|---|---|
| HMIS Sync Settings | org | Metabase connection and queries, one per hospital |
| HMIS Sync Log | org | One row per source per run |
| Bahmni Patient Visit Log | org | Raw visit rows |
| Odoo Invoice Log | org | Raw invoice rows and the computed split |
| Odoo Return Log | org | Odoo returns (credit notes); they reduce the bill they are against |
| Org Sync Settings (single) | both | Push settings; `is_central_site` flag |
| Org Sync Log | org | One row per push run |
| Org Sync Deletion | org | Queue of deletions to send |
| Org Sync Shareable Field | org | Fields an org may choose not to share |
| Sync Partner Organization | central | Maps an organization to its API user |
| Org Sync Status Summary / Detail | central | What each org reports about its own pending and failed records |
| Central Sync Deletion Log | central | Records deleted on an org's request |
| Master Data Duplicate Flag | central | Near-duplicate master names created by sync |
| Claim Quality Flag | central | Data-quality and possible-fraud findings |

Child tables: Patient Assessment Answer, Patient Registration History (+ Answer), Service List and
Percentage, Service log, Hospital Registration Yearly Data, Insurance, Departments, Org Sync
Excluded Field, Org Sync Excluded Claim Field.

## hooks.py

| Hook | What it does |
|---|---|
| `add_to_apps_screen` | "NWP" tile on the apps screen, opens `/app/network-hospital` |
| `app_include_js` | `workspace_nav_fix.js` |
| `after_install` | `nwp.install.after_install` |
| `after_migrate` | Recreates the org-sync Scheduled Job Type |
| `doc_events` `on_update` | Patient Registration, Patient Claim Form, Network Hospital Budget, Budget Disbursement: mark for re-push if a shared field changed |
| `doc_events` `on_trash` | Same four DocTypes: queue the deletion for central |
| `scheduler_events` hourly | Re-check the org-sync Scheduled Job Type |
| cron `*/15 * * * *` | HMIS sync (`hmis_sync_settings.scheduled_sync`) |
| cron `0 3 * * *` | Data-quality recompute (central only) |
| `fixtures` | Number Cards, Workspace Sidebar, Desktop Icons, Roles, Approve Status, Document Status, Assessment Questions and Options |

The org → central push itself is not in `hooks.py`. It is a **Scheduled Job Type** created from
Org Sync Settings, so each site can choose its own time. See [SYNC.md](SYNC.md).

## Pages and reports

| Name | Type | Purpose |
|---|---|---|
| `nwp-dashboard` | Page | Programme dashboard: KPIs, contributions, drill-downs, Excel export. Approved claims only. |
| `central-sync-status` | Page | Org site: what was pushed and what failed. Central: what was received, deletions, data-quality review. |
| `visit-invoice-details` | Page | HMIS sync review: visits matched to invoices, orphans, manual review. |
| `claim-quality-checks` | Page | Older standalone data-quality screen (System Manager). Now embedded in Central Sync Status. |
| Network Hospital Budget Summary | Report | Budget, disbursed, utilised, balance |
| Daily Sync Summary | Report | Patients, visits and invoices synced per day |
| Visit Invoice Matching | Report | Per visit: matched invoices and totals |

## Patches

`nwp/patches.txt`. Pre-model-sync: `rename_assessment_question_options_to_label`. Post-model-sync:
`backfill_doctor_master`, `backfill_assessment_answer_labels`, `seed_org_sync_shareable_fields`,
`backfill_organization_fields`.

When you rename or move a field that already has data, add a patch here.
