# Branching strategy

This app targets Frappe v16 only.

| Branch    | Purpose                                   | Frappe version     |
|-----------|-------------------------------------------|--------------------|
| `develop` | Day-to-day work. Deployed to UAT.         | `>=16.0.0,<17.0.0` |
| `main`    | Released code. Deployed to production.    | `>=16.0.0,<17.0.0` |

```
develop ──(pull request)──► main
 daily work, UAT             releases, production
```

## Rules

1. Commit and push all work to `develop`. Never commit directly to `main`.
2. When `develop` is ready to release, open a pull request from `develop` into `main`.
3. Wait for CI (tests and linters) to pass, then merge with **Create a merge commit**.
   Do not use squash or rebase merges. They give `main` different commits from
   `develop` and cause false conflicts on later pull requests.
4. Run `git pull --rebase` before you start work, to avoid "Merge branch ..." commits.
5. If an urgent fix has to go straight to `main`, merge `main` back into `develop` afterwards.

## Commit messages

Use the format `type: short description`. A commit-msg hook in `.pre-commit-config.yaml`
checks this after you run `pre-commit install`.

| Type       | Use for                                  |
|------------|------------------------------------------|
| `feat`     | a new feature or screen                  |
| `fix`      | a bug fix                                |
| `refactor` | restructuring without behaviour change   |
| `perf`     | speed improvement                        |
| `test`     | adding or fixing tests                   |
| `docs`     | documentation                            |
| `ci`       | GitHub Actions / workflows               |
| `chore`    | anything else (dependencies, cleanup)    |

Examples: `feat: add duplicate invoice check`, `fix(sync): retry failed org sync`.
