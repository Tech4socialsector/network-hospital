# Roles and permissions

## Roles

| Role | Shipped as | Who | What they do |
|---|---|---|---|
| NWP Data Entry | fixture | Hospital staff | Create and edit registrations and claims. Cannot approve. |
| NWP Approver | fixture | Programme approver | Approve claims or send them back. Can change only `approval_status`, `comment` and `approver` on a claim. |
| System Manager | Frappe | Admin / APF team | Everything: budgets, disbursements, masters, sync settings, logs, data-quality review |
| NWP HMIS API | **create by hand** | API user for a hospital system | Calls the REST API for the hospitals in its User Permissions |

## Permission matrix

r = read, w = write, c = create, d = delete.

| DocType(s) | System Manager | NWP Data Entry | NWP Approver |
|---|---|---|---|
| Patient Registration | r w c d | r w c | r w |
| Patient Claim Form (normal fields) | r w c d | r w c | r w (other changes reverted on save) |
| Patient Claim Form (approval fields, permlevel 1) | r w | — | r w |
| Masters (Organization, Hospital, Doctor, Department, Financial Year, State, District, Assessment, Other Donor, Service List and Rates…) | r w c d | r w | r w |
| Hospital Registrations | r w c d | r | r |
| Budget, Disbursement, Type of service, Approve/Document Status, Assessed/Verified By, all sync and log DocTypes | r w c d | — | — |

Data entry and approver users cannot create new master records (for example a new Doctor) from
a form. Ask a System Manager to add them.

## Things to know

- There are **no row-level rules** (`has_permission` / `permission_query_conditions` are not used).
  A data entry user can see every hospital's data on the site. This is fine when one site serves
  one organization.
- The approver restriction is code, not DocPerm: `restrict_approver_to_approval_fields` in
  `patient_claim_form.py`.
- The REST API scopes by hospital through User Permissions; Desk does not.
- The Desk pages `nwp-dashboard`, `central-sync-status` and `visit-invoice-details` have no role
  list. See [KNOWN_ISSUES.md](KNOWN_ISSUES.md).
