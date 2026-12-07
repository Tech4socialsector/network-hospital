# Development guide

## 1. Set up a local bench

You need Python 3.14, Node 24, MariaDB 11.x, Redis and `bench`
([Frappe install guide](https://docs.frappe.io/framework/user/en/installation)).

```bash
bench init --frappe-branch version-16 frappe-bench
cd frappe-bench
bench get-app https://github.com/Tech4socialsector/network-hospital --branch develop
bench new-site nwp.localhost
bench --site nwp.localhost install-app nwp
bench --site nwp.localhost set-config developer_mode 1
bench start
```

Open http://nwp.localhost:8000/app/network-hospital.

To try the central-site features locally, create a second site, set
`Org Sync Settings → is_central_site` on it, and point the first site's `central_url` at it.

## 2. Before your first commit

```bash
cd apps/nwp          # the app folder inside the bench
pre-commit install   # installs both the pre-commit and the commit-msg hooks
```

Every commit then runs ruff (lint, imports, format), prettier, eslint and the commit message check.

## 3. Branches

See [BRANCHING.md](../BRANCHING.md). In short:

```
feature work ──► develop (UAT) ──pull request──► main (production)
```

- Commit to `develop`. Never commit to `main`.
- Release with a PR from `develop` to `main`, merged with **Create a merge commit** (never squash).
- `git pull --rebase` before you start.

## 4. Commit messages

`type: short description`. Types: `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `ci`, `chore`.

```
feat: add duplicate invoice check
fix(sync): retry failed org sync records
docs: explain the org sync flow
```

## 5. Tests

Tests live next to each DocType as `test_<doctype>.py` and use `frappe.tests.IntegrationTestCase`.

| File | Covers |
|---|---|
| `nwp/nwp/doctype/patient_claim_form/test_patient_claim_form.py` | default statuses, invoice-number uniqueness, visit/discharge/invoice dates, funding-path clearing, fields fetched from the registration |
| `nwp/nwp/doctype/patient_registration/test_patient_registration.py` | duplicate Patient ID rule, question rows, total score |

The other `test_*.py` files are empty. Not covered yet: org sync, HMIS sync, the REST API,
data-quality checks, the approver restriction and re-registration.

Run them:

```bash
bench --site nwp.localhost set-config allow_tests true
bench --site nwp.localhost run-tests --app nwp
bench --site nwp.localhost run-tests --doctype "Patient Claim Form"   # one DocType
```

Use a separate test site if your main local site has data you want to keep.

## 6. CI (GitHub Actions)

| Workflow | When | What |
|---|---|---|
| `.github/workflows/ci.yml` | Push to `develop` / `main`, every PR | Creates a fresh bench (Frappe version-16, MariaDB 11.8), installs the app, runs all tests |
| `.github/workflows/linter.yml` | Every PR | pre-commit, Semgrep (Frappe rules, only on changed lines) and pip-audit |

A PR should not be merged until both are green. Semgrep commonly asks for:
- type hints on every `@frappe.whitelist()` method's arguments;
- `_()` / `__()` around user-facing text, with `{0}` placeholders instead of f-strings.

## 7. Common tasks

| Task | How |
|---|---|
| Add or change a field | Edit the DocType in Desk with `developer_mode` on. The JSON under `nwp/nwp/doctype/<name>/` changes; commit it. |
| Rename a field that has data | Add a patch in `nwp/patches/` and list it in `patches.txt`. |
| Change default records (roles, statuses, questions) | Update `nwp/fixtures/*.json` and the `fixtures` list in `hooks.py`. Fixtures are re-applied on every migrate. |
| Change contribution maths | Change it in `patient_claim_form.js`, `api/patient_registration_claim.py` (`_calculate_contributions`) and the HMIS split (`hmis_sync_settings.py`). |
| Add a field to central sync | Add it to `REGISTRATION_FIELDS` / `CLAIM_FIELDS` / … in `org_sync_settings.py`. If orgs may opt out, add it to the shareable fields patch. |
| Debug a sync | Org: **Org Sync Log**, **Central Sync Status** page, `central_push_error` on the record. Central: **Error Log**. HMIS: **HMIS Sync Log**, **Visit & Invoice Details** page. |

## 8. Pull requests

The PR template (`.github/pull_request_template.md`) asks for what changed, how it was tested and
a checklist. For a `develop` → `main` release PR, list the features and fixes going out.
