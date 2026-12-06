# Deployment

## Environments

| Environment | Branch | Where |
|---|---|---|
| UAT | `develop` | Frappe Cloud, UAT bench group |
| Production | `main` | Frappe Cloud, production bench group |

On Frappe Cloud the branch is set **per bench group**, not per site. Every site on a bench group
runs the same code. Keep UAT sites and production sites on separate bench groups, otherwise
switching UAT to `develop` also changes production.

Deploying: merge into the branch, then on Frappe Cloud open the bench group → **Deploy** (or
enable auto-deploy). The deploy runs `bench migrate`, which applies patches and fixtures.

## Releases

1. Open a PR `develop` → `main`. Wait for CI.
2. Merge with **Create a merge commit**.
3. Create a GitHub release with a tag `vX.Y.Z` on `main` and release notes listing features and fixes.
4. Deploy the production bench group.

## Setting up a new organization site

1. Install the app. Fixtures add the roles, statuses and assessment questions.
2. **Masters** (Master workspace):
   - Organization Name, then Hospital With Organization (set its organization).
   - Type of service: "In Patient Service" and "Out Patient Service" (exact names).
   - Department, Doctor, Financial Year, Approver, Assessed By, Verified By.
   - Other Donor Name (with `discount_account_head` if HMIS sync is used).
   - Service List and Rates, Hospital Registrations (agreed method for subsidy).
   - Extra Approve Status values such as "Sent back for revision".
3. **NWP Settings**: turn off `use_nwp_agreed_rate_model` if the organization has no MOU rates.
4. **Users**: give staff NWP Data Entry or NWP Approver.
5. **Org Sync Settings**: `is_central_site` off, `enable_sync` on, schedule, `central_url`,
   `api_key` and `api_secret` (from the central team). Save; this creates the scheduled job.
6. **HMIS sync** (Bahmni/Odoo hospitals only): one HMIS Sync Settings record per hospital. Use
   **Test Connection** and the previews before enabling.
7. **REST API** (hospitals with their own system only): create the role `NWP HMIS API`, an API
   user with only that role, User Permissions on Hospital With Organization, and an API key.
8. Make sure the scheduler is on and a **long** queue worker runs (Frappe Cloud does this by default).

## Setting up the central site

1. Install the app. In **Org Sync Settings** set `is_central_site` on and leave `enable_sync` off.
2. For each partner organization:
   - create a User and generate its API key and secret;
   - create a **Sync Partner Organization** (organization name, `api_user` = that user);
   - give the user write permission on Patient Claim Form and permission to create File
     (attachments are uploaded through the standard Frappe endpoints, which check permissions);
   - send the key and secret to the organization securely.
3. Masters are created automatically as data arrives. Review **Master Data Duplicate Flag** now and then.
4. Data-quality checks run daily at 03:00. Review them on the **Central Sync Status** page.
