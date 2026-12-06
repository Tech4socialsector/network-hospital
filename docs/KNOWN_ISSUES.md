# Known issues and gaps

Found while writing these docs (December 2026). None are fixed yet. Pick these up as tasks.

## Security

| Issue | Where |
|---|---|
| Whitelisted methods on the Desk pages have no role check, so any logged-in user can call them (some use raw SQL) | `nwp/nwp/page/central_sync_status/central_sync_status.py`, `nwp/nwp/page/visit_invoice_details/visit_invoice_details.py` |
| The pages `nwp-dashboard`, `central-sync-status`, `visit-invoice-details` have no role list | page JSON files |
| Metabase calls use `verify=False` (TLS not verified) | `hmis_sync_settings.py` |
| `SECURITY_REVIEW.md` is from July 2026 and does not cover the REST API, org sync or the newer pages | `SECURITY_REVIEW.md` |
| The `NWP HMIS API` role is used in code but not shipped as a fixture | `nwp/api/patient_registration_claim.py` |

## Logic

| Issue | Where |
|---|---|
| Contribution maths is in three places (JS, REST API, HMIS sync) and can drift | see [BUSINESS_FLOWS.md](BUSINESS_FLOWS.md#who-pays-the-contribution-maths) |
| Desk saves do not recalculate contributions on the server; a claim imported or edited without the form keeps whatever was typed | `patient_claim_form.py` |
| HMIS mapping finds registrations by `patient_id` only, but Patient IDs are unique only per hospital | `visit_invoice_details.py` `_map_visits_to_registration` |
| Budget Summary report counts all claims, not only approved ones; the dashboard counts approved only | `report/network_hospital_budget_summary` |
| Network Hospital Budget has `organization_name` unique, so one budget per organization, while sync code expects several grants a year | `network_hospital_budget.json`, `api/org_sync.py` |
| Surplus/Deficit is calculated as income **+** expenditure | `hospital_registrations.js` `calculate_totals` |
| The approver restriction does not cover child tables | `restrict_approver_to_approval_fields` |
| HMIS Sync Settings fields `batch_size` and `match_field` are not used | `hmis_sync_settings.py` |
| `HMIS Field Mapping` and `Hospital Service` DocTypes are unused | |

## Tests

Only Patient Claim Form and Patient Registration have tests. Sync, the REST API and data-quality
checks have none.
