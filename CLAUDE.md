# NWP: Network Hospital Programme (Frappe app)

A Frappe v16 app for the APF Network Hospital Programme. Partner hospitals register patients and raise claims. Budgets and disbursements are tracked. Each organization's data is collected by one central site.

## Sites

| Where | Site |
|---|---|
| Local bench | `/home/sharmila-m/frappe-bench`, app at `apps/nwp` |
| Local central (default, :8000) | `network-hospital` |
| Local test organization | `nwp-partner-test.localhost`, run on demand with `bench --site nwp-partner-test.localhost serve --port 8010 --noreload` |
| Organization sites (Frappe Cloud) | chinchpada, sscf-apf, bethesda, sittilingivalley (`*.m.frappe.cloud`) |
| UAT central | `uat-nwp.m.frappe.cloud` |

## Git and pull requests

- Work on `develop`. `main` is the deploy branch and changes only through a pull request from `develop`. Never push to `main`, and never merge a PR yourself.
- Commit or push only when the user asks. "Deploy this" means: commit on `develop` → push → open or update the PR to `main`. The user merges, then deploys on Frappe Cloud.
- Write every PR body with the `pr` skill (Summary / Evidence / Merge Danger).
- **Screenshots:** any PR that changes something on screen (a form, page, dashboard, button or label) must include screenshots in Evidence. Take them from the local site with Playwright. Push them to the images-only `pr-screenshots` branch under `pr-<number>/`, and link them as `https://github.com/Tech4socialsector/network-hospital/blob/pr-screenshots/pr-<number>/<file>.png?raw=true`. The repo is **public**, so screenshots must never show real patient data or real keys.
- No Claude attribution lines (`Co-Authored-By`, "Generated with Claude Code") in commits or PR bodies.
- `gh pr edit --body-file` fails on this repo. Use `gh api -X PATCH repos/Tech4socialsector/network-hospital/pulls/<n> -F body=@file`.

## Skills: which to use when

| Task | Skill |
|---|---|
| Any change in this app (code, migrate, tests) | `frappe-app-dev` |
| Writing a PR body | `pr` |
| Dashboards, KPI cards, tables, drill-downs, exports | `dashboard-guide` |
| Vue / frappe-ui screens | `frappe-ui`, `frappe-vue-standards`, `vue-architecture`, `vue-common-components` |
| Test-first bug fixes or features | `tdd` |
| Reviewing a change before PR | `code-review`, `security-review` |
| Driving a browser (screenshots, clicking through a form) | `agent-browser` |
| Motion, mobile feel | `animate`, `mobile-native`, `apple-design` |

## Working rules

- **Test on the real local site before saying something works.** Run it with `bench --site <site> console` or the browser. A code read alone is not enough.
- **Restore what you change while testing.** Read a flag (for example `is_central_site`) before toggling it, and put back that exact value. Functions that commit inside can't be rolled back, so save and restore state yourself.
- **Permission checks:** use `frappe.has_permission("<DocType>", "write", throw=True)`. Don't hard-code a role such as `frappe.only_for("System Manager")` in new code.
- **When rearranging a screen**, use only what is already there. Don't add new sections, numbers or features nobody asked for.
- **UI colour:** one accent colour plus greys, no colour per card. The default accent is navy `#1e3a5f`. Visit & Invoice Details uses slate green `#293d3d`, and its patient page uses teal `#0f766e`. Use light header tints, not dark filled headers. Cards side by side line up in even rows.
- **Dashboard drill-downs** open in a new browser tab, never in a dialog. Exceptions:
  - Central Sync Status "why stuck" uses a popup.
  - On Visit & Invoice Details, the patient page opens in the same tab.

## Org → central sync (fetch only)

Organization sites never send anything themselves. Central collects from them.

- **Organization site:** Org Sync Settings holds `enable_sync`, "User Central Collects With" and the fields not shared. That user needs API keys but no roles. Central calls endpoints in `nwp/api/central_fetch.py`. "Send Everything Again" marks every record to be collected again, for example after moving to a new central.
- **Central site:** each Sync Partner Organization has a site URL, API key, API secret and fetch schedule. **Every partner with a site URL is fetched automatically.** Records are saved by `nwp/api/org_sync.py` (`save_record` / `remove_record` / `save_status_report`) and matched by `source_org` + `source_name`, so there are no duplicates.
- **Scheduling:** the fetch and HMIS sync run as Scheduled Job Types created from their settings, linked to a Scheduler Event so `bench migrate` keeps them. `after_migrate` and an hourly check re-create them.
- **Never leave a real organization URL in a local partner record.** The local scheduler is on and would collect from the live site.

## Deploy risks

`bench migrate` on Frappe Cloud treats the repo as the truth:

- Workspaces made only in the cloud Desk UI are deleted.
- Fixture data edited on the cloud (Assessment Question / Option) is overwritten.

Before a deploy, export and commit any such cloud-side edits (`bench export-fixtures`).

## Handy commands

```bash
cd /home/sharmila-m/frappe-bench
bench --site network-hospital migrate
bench --site network-hospital console          # run checks against real data
bench --site network-hospital execute <dotted.path>
```

`bench execute` can fail on a brand-new module. In that case use the console:

```bash
echo 'exec(open("/path/script.py").read(), {})' | bench --site <site> console
```
