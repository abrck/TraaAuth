# Contributing

Contributions are welcome. For repository layout, local setup, and test suites, see [docs/developing.md](docs/developing.md).

## Pull Requests

1. **Keep changes focused**: One clear goal per PR; avoid unrelated refactors or bulk reformatting.
2. **Use Conventional Commits for PR titles** (enforced by CI):
   `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert` (append `!` for breaking changes).
3. **Verify before opening**: Run the relevant checks from [docs/developing.md](docs/developing.md#verification-matrix) and summarize what you changed and tested.
4. **Keep docs & code in sync**: Update [docs/api.md](docs/api.md), [docs/deploy.md](docs/deploy.md), or [docs/editing.md](docs/editing.md) whenever endpoints, defaults, or protocols change.

## Issues & Security

- Use the [issue templates](.github/ISSUE_TEMPLATE/bug_report.yml) and redact real secrets, hostnames, license keys, or user data before posting logs.
- **Do not report security vulnerabilities publicly**—follow [SECURITY.md](SECURITY.md).
