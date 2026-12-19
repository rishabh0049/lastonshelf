---
name: lastonshelf-verify
description: Verify LastOnShelf release readiness, offline checkout and reconciliation, inventory concurrency or a hosted demonstration. Use the repository's actual build, PostgreSQL, Chromium and seeded replay checks, with observed results and explicit scope.
---

# Verify LastOnShelf

Operate from the repository root. Read `AGENTS.md` and `docs/VERIFICATION.md`; for protocol changes also read `docs/PRODUCT.md` and `docs/SYSTEM_DESIGN.md`. Check the current revision and working tree so each result is attributable to the source actually tested. Keep all test sessions and inventory data synthetic.

## Local verification

For release readiness, install the locked dependencies if needed and run:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
node scripts/with-postgres.ts corepack pnpm test:integration
node scripts/with-postgres.ts corepack pnpm test:e2e
```

The PostgreSQL wrapper provisions a disposable database. Install Playwright Chromium if necessary using the README instructions. Never substitute a production database for the disposable fixture. For a focused change, select the relevant tests from the verification matrix rather than repeating unrelated checks.

When evaluating inventory safety or forecasting, use the same independent replay workload and record the seed. The scheduled CI matrix uses seeds `42191`, `196613` and `709607` with 1,500 generated schedules per seed:

```sh
REPLAY_SEED=42191 REPLAY_RUNS=1500 corepack pnpm test tests/unit/simulator.test.ts
```

For failures, reproduce them using the seed, test or browser trace, inspect the relevant transaction boundary and repeat affected checks after a fix. Examine both receipt recovery and exact retry behavior when making changes to synchronization; a successful UI state alone does not establish inventory consistency.

## Hosted or optional model verification

For an explicitly requested hosted release check, run the smoke script against the actual HTTPS origin. The ordinary smoke checks readiness, shell and API isolation without admitting a workspace:

```sh
node scripts/smoke-deployment.ts https://lastonshelf.onrender.com
```

For a full hosted transactional demonstration, add `--workspace` to test admission, and run the two browser workflows against that synthetic deployment:

```sh
E2E_BASE_URL=https://lastonshelf.onrender.com corepack pnpm test:e2e --grep 'isolated counters and racing tabs|forecast approval retries'
```

These browser tests create synthetic workspaces and deliberately lose acknowledgments in the test browser. The hosted demo is keyless; verify live GPT only when requested and with a configured server-side key on the local temporary database, using `corepack pnpm test:ai`. Keep model credentials out of evidence and command output.

## Report

Record the source revision, commands, pass/fail counts, replay seed, environment and any uncovered scope. Keep local results distinct from hosted and GitHub workflow results. Report a model check only if an actual provider responded, and never claim a review or deployment succeeded based solely on configuration. Update `docs/VERIFICATION.md` when the user requests release evidence. See `docs/BENCHMARKS.md` for separate latency measurements and `docs/JUDGE_DEMO.md` for the manual demonstration.
