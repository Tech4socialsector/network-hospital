# Business flows

How the programme works, step by step, and where each step lives in the code.

```mermaid
flowchart LR
    A["Patient Registration<br/>(scorecard, PID-###)"] --> B["Patient Claim Form<br/>(one per visit, PCID-###)"]
    B --> C{"Approver"}
    C -- "Approved" --> D["Pushed to central site"]
    C -- "Sent back for revision" --> B
    D --> E["Dashboard, budget utilisation,<br/>data-quality checks"]
    F["Network Hospital Budget<br/>Budget Disbursement"] --> E
```

There is no Frappe workflow and no DocType is submittable. Approval is the `approval_status`
link field on the claim.

## 1. Patient Registration

Code: `nwp/nwp/doctype/patient_registration/patient_registration.py` and `patient_registration.js`.

A registration is the patient's identity plus a socio-economic assessment. A patient has **one
registration for life**; re-assessment reuses the same document.

1. **New form.** The questions are loaded from `Assessment Question` (one row per question in
   `assessment_answers`). This also happens on the server in `validate` when rows are empty,
   so Data Import works.
2. **Answer the questions.** Each answer is an `Assessment Question Option` with a `score`.
   `total_score` is the sum of the scores, calculated live in the browser and again on save.
3. **Pincode.** Typing a pincode calls `get_location_from_pincode`, which asks
   api.postalpincode.in and creates the `State List` / `District List` records if they are missing.
4. **Organization.** Filled from the hospital (`Hospital With Organization.organization`).
5. **Duplicate rule** (`validate_duplicate_patient_id`):

   | Case | Result |
   |---|---|
   | Same Patient ID, same hospital | Rejected |
   | Same Patient ID, different hospital | Allowed |
   | Same Patient ID, hospital left blank | Rejected if the ID exists anywhere |

6. **Re-registration.** When `assessed_on` is 36 months or older, a **Register** button appears.
   `start_reregistration` copies the current assessment into `registration_history` and
   `registration_history_answers`, clears the assessment, sets `document_status` to
   "Registration In-Progress" and reloads the questions.

`document_status` is either "Registration In-Progress" or "Registration Completed".

## 2. Patient Claim Form

Code: `nwp/nwp/doctype/patient_claim_form/patient_claim_form.py` and `patient_claim_form.js`.

One claim is one subsidised visit (out-patient) or admission (in-patient). It links to the
registration through `prid`.

### What happens on save (`validate`, in this order)

| Step | Function | Rule |
|---|---|---|
| 1 | `restrict_approver_to_approval_fields` | A user who is only an NWP Approver can change just `approval_status`, `comment` and `approver`. Other changes are reverted. |
| 2 | `resolve_prid_from_patient_id` | If `prid` is blank, find it from `patient_id` (only when exactly one registration matches). |
| 3 | `sync_fields_from_registration` | Fill name, gender, age, patient ID, hospital and organization from the registration. |
| 4 | `validate_date_of_visit` | The visit date cannot be in the future. |
| 5 | `sync_date_of_discharge` | For anything other than "In Patient Service", discharge date = visit date. |
| 6 | `sync_invoice_date` | Invoice date defaults to the discharge date. |
| 7 | `clear_contribution_fields_for_other_side` | Zero the fields of the funding path that was not chosen. |
| 8 | `validate_invoice_number_unique` | Invoice number must be unique per hospital. Blank and "0" are ignored. Odoo bill numbers like `INV/2026/48873` are accepted. |

Note: on claims, the field `organization_copy` holds the **hospital**, and `organization` holds
the organization.

### Who pays: the contribution maths

The field "Does it require NWP contribution" (`does_it_require_apf_contribution`) picks the path.

**Yes: APF pays part of the bill**

```
hospital contribution (default) = max(0, total bill − bill at agreed MOU rates)
APF contribution                = max(0, bill at agreed rates − patient contribution − additional hospital contribution)
```

If `NWP Settings.use_nwp_agreed_rate_model` is off, the agreed bill is the same as the total bill
and the agreed-rate fields are hidden.

**No: another donor pays**

```
other donor contribution = max(0, total bill − patient contribution − additional hospital contribution)
```

and `other_donor_name` must be set.

> These formulas run in the browser (`patient_claim_form.js`) for Desk users. The server
> calculates them only in the REST API (`_calculate_contributions` in
> `nwp/api/patient_registration_claim.py`) and in HMIS sync. If you change the formula, change
> all three places.

### Approval

| Field | Values | Who can change it |
|---|---|---|
| `approval_status` (link to Approve Status) | "Pending for approval" (default), "Approved", and any others you add, such as "Sent back for revision" | NWP Approver, System Manager (the field is permlevel 1) |
| `comment` | Shown when sent back for revision | same |
| `approver` | Link to Approver | same |
| `document_status` (link to Document Status) | "Claim form partially filled" (default) and others | data entry |

**Approved** is the switch that matters. Only approved claims are pushed to central, counted on
the dashboard and checked for data quality.

### Other form behaviour

- The hospital's "Agreed method for subsidy" (from `Hospital Registrations`) is shown on the form.
- `service_and_rate` rows list the agreed services used. The same service cannot be added twice.

## 3. Budgets and disbursements

- **Network Hospital Budget**: the approved grant for an organization or hospital and financial year.
- **Budget Disbursement**: money paid out.
- Both are System Manager only and have no controller logic.
- The **Network Hospital Budget Summary** report shows budget, disbursed, utilised (sum of
  `apf_contribution`) and balance per organization.

## 4. Dashboard

Desk page `nwp-dashboard` ("APF Hospital Programme Dashboard"), in
`nwp/nwp/page/nwp_dashboard/`. Open it from the **View Dashboard** or **Network Hospital** workspace.

- Reads claims, budgets and disbursements through `/api/resource`, so it shows only what the
  user is allowed to read.
- Counts **Approved** claims only.
- Filters: department, service, financial year, date range, donor.
- Drill-down tables and an Excel export (SheetJS loaded from a CDN).

## 5. Where data comes from

Claims and registrations can be created three ways. All three end in the same DocTypes.

| Source | How | Details |
|---|---|---|
| Data entry staff | Desk forms | This page |
| Bahmni + Odoo hospitals | Scheduled pull through Metabase | [SYNC.md, part 1](SYNC.md#1-hmis-sync-bahmni-and-odoo-through-metabase) |
| Hospitals with their own HMIS | REST API | [SYNC.md, part 2](SYNC.md#2-hmis-rest-api) |
