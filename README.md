# Network Hospital Programme (NWP)

A Frappe app for the Azim Premji Foundation (APF) **Network Hospital Programme**. APF pays a
subsidy towards the treatment of poor patients at partner hospitals. This app records:

- who the patient is and whether they qualify (**Patient Registration**, a socio-economic scorecard)
- each subsidised visit and how the bill is split between patient, hospital, APF and other donors
  (**Patient Claim Form**)
- the approval of each claim
- budgets and disbursements per hospital or organization
- a programme dashboard and data-quality checks

Each partner organization runs its own site (the **org site**). Approved claims are pushed to one
**central site** that APF uses to see the whole programme.

```mermaid
flowchart LR
    HMIS["Hospital HMIS<br/>(Bahmni + Odoo via Metabase,<br/>or REST API)"] --> ORG
    Staff["Data entry staff<br/>and approvers"] --> ORG
    ORG["Org site<br/>(one per partner organization)"] -- "approved claims,<br/>budgets, deletions" --> CEN["Central site<br/>(APF)"]
    CEN --> QC["Dashboard and<br/>data-quality review"]
```

| | |
|---|---|
| App name (Python module) | `nwp` |
| Repository | `Tech4socialsector/network-hospital` |
| Frappe version | v16 only (`>=16,<17`) |
| Python / Node | 3.14 / 24 |
| Frontend | Frappe Desk (forms, workspaces and custom Desk pages). No separate Vue app. |

## Documentation

Read in this order if you are new:

| Document | What you will learn |
|---|---|
| [docs/GLOSSARY.md](docs/GLOSSARY.md) | Domain words used in the code: PRID, APF contribution, MOU rates, org site, central site |
| [docs/BUSINESS_FLOWS.md](docs/BUSINESS_FLOWS.md) | Patient registration, claim forms, contribution maths, approval, budgets, dashboard |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Folder layout, DocTypes, hooks, scheduled jobs, pages and reports |
| [docs/SYNC.md](docs/SYNC.md) | The three integrations: HMIS sync, HMIS REST API, org → central sync |
| [docs/ROLES.md](docs/ROLES.md) | Roles and who can do what |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Local setup, branches, commit messages, tests, CI |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Frappe Cloud, setting up a new org site or the central site, releases |
| [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md) | Gaps and oddities found in the code that are not fixed yet |
| [BRANCHING.md](BRANCHING.md) | Branch rules (`develop` → `main`) and commit message format |
| [SECURITY_REVIEW.md](SECURITY_REVIEW.md) | Security review from July 2026 (partly out of date, see the note at the top) |

## Quick start (local)

```bash
cd ~/frappe-bench                       # a bench on Frappe version-16
bench get-app https://github.com/Tech4socialsector/network-hospital --branch develop
bench new-site nwp.localhost
bench --site nwp.localhost install-app nwp
bench --site nwp.localhost set-config developer_mode 1
bench start
```

Open http://nwp.localhost:8000/app/network-hospital and log in as Administrator.
See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for the full setup, including pre-commit and tests.

## Working on this repo

- Work on `develop`. `main` only changes through a pull request from `develop`, merged with
  **Create a merge commit**.
- Commit messages: `type: short description`, for example `fix: reject duplicate invoice number`.
- Run `pre-commit install` once after cloning, so formatting and the commit message check run on every commit.
- Run the tests before opening a PR: `bench --site nwp.localhost run-tests --app nwp`.

## License

MIT
