# Contributing to LastOnShelf

Start with the [README](README.md), [architecture](docs/ARCHITECTURE.md) and [system design](docs/SYSTEM_DESIGN.md). The project uses synthetic inventory data for development and testing.

## Local development

Fork the repository, create a branch for your proposed change and follow the [quick demo setup](README.md#quick-demo-macos-or-linux-including-wsl).

Use TypeScript, the pinned pnpm workspace and four-space indentation. Keep inventory conservation, atomic wallet updates, server transactions and operation deduplication intact. Changes to the synchronization protocol should include relevant design and acceptance-test updates.

## Verify a change

```sh
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
corepack pnpm exec playwright install --with-deps chromium --only-shell
node scripts/with-postgres.ts corepack pnpm test:integration
node scripts/with-postgres.ts corepack pnpm test:e2e
```

The integration and browser commands require PostgreSQL server binaries. Use a disposable database, and use the optional model checks only with your own server-side API key. See [verification](docs/VERIFICATION.md) for tested failure scenarios and benchmarks.

## Issues and pull requests

- For a reproducible bug, include the environment, steps, expected and observed behavior. Include the simulation seed or synthetic inventory details when applicable.
- Keep a pull request focused on one change. Explain its behavior and test coverage, and update the applicable docs.
- Use a descriptive commit subject, for example `fix(sync): retain rejected receipt across reload`.
- Keep keys, private evidence, customer records and real inventory data out of issues, pull requests, commits and logs.

For inventory integrity or security limitations, review the project's [trust model](docs/SECURITY.md) before reporting a finding.
