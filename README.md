# LastOnShelf

**Offline inventory without overselling**

[![CI](https://github.com/rishabh0049/lastonshelf/actions/workflows/ci.yml/badge.svg)](https://github.com/rishabh0049/lastonshelf/actions/workflows/ci.yml) [![Invariant replay](https://github.com/rishabh0049/lastonshelf/actions/workflows/replay.yml/badge.svg)](https://github.com/rishabh0049/lastonshelf/actions/workflows/replay.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

One item left. Three counters offline. Only one sale.

LastOnShelf is a TypeScript inventory engine for retail counters that reserve items from a shared store pool. The store assigns **selling rights** while counters are connected. A counter can accept an offline order only if its local wallet covers the full basket. When the connection returns, the counter uploads its orders and PostgreSQL records each sale once.

[Live demo](https://lastonshelf.onrender.com) · [Judge walkthrough](docs/JUDGE_DEMO.md) · [Architecture](docs/ARCHITECTURE.md) · [Build with Codex](docs/DELIVERY.md)

> **Note:** The live demo runs on Render's free tier, which [sleeps after 15 idle minutes](https://render.com/docs/free). The first visit after that can take about a minute to load while the service wakes. Later requests skip this delay while it stays awake.

![Replay lab comparing allocation strategies on held-out demand](docs/replay-demo.png)

## Engineering highlights

- Offline checkout persists the wallet debit, receipt and retryable upload in one IndexedDB transaction.
- PostgreSQL serializes conflicting store mutations, checks available selling rights and returns the same stored result for repeated operation IDs.
- The replay engine compares cached stock with selling rights and evaluates four forecasting strategies on identical synthetic demand.
- Optional GPT investigation selects evidence-backed answers from a committed inventory revision.

The reviewed v0.1.4 release passed 35 standard automated tests, 4,500 generated schedules and both critical hosted browser workflows. The local benchmarks measured 18.70 ms p95 for a five-item offline checkout and 211.92 ms p95 for sale posting in bursts across 20 terminals. [Verification](docs/VERIFICATION.md) · [Benchmark environment and results](docs/BENCHMARKS.md)

## Get started

Clone the repository:

```sh
git clone https://github.com/rishabh0049/lastonshelf.git
cd lastonshelf
```

### Quick demo (macOS or Linux, including WSL)

Install Node.js 22.18 or newer, Corepack and PostgreSQL server binaries (`initdb`, `pg_ctl`, and `createdb`). On Windows use WSL or Docker Compose. Then run:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm build
corepack pnpm demo
```

Open [localhost:3000](http://localhost:3000). The command starts a temporary database and removes it when stopped. It requires no model API key. The hosted sandbox also works without a key. Follow the [AI setup](#ai-features) for live GPT answers.

### Docker Compose

Install Docker with the Compose plugin. In a POSIX shell, create the local signing secret and start the stack:

```sh
test -e .env || printf 'APP_SECRET=%s\n' "$(openssl rand -hex 32)" > .env
docker compose up --build
```

Open [LastOnShelf on localhost](http://localhost:3000). Compose starts PostgreSQL, applies versioned SQL migrations, and serves the exported PWA and API on one origin. Retain the `inventory` volume to keep the demo workspaces. For an existing `.env`, set `APP_SECRET` in that file and preserve your other settings. If you override the published `PORT`, update any explicitly configured `APP_ORIGIN` to match.

For an HTTPS host, use the [deployment runbook](docs/DEPLOYMENT.md), including the HTTP and browser acceptance checks.

### Node.js and PostgreSQL

Use Node.js 22.18 or newer with Corepack and a dedicated PostgreSQL database. Copy `.env.example` to `.env`, set `APP_SECRET` to a random secret of at least 32 characters, and set `DATABASE_URL` to that database.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm db:migrate
corepack pnpm build
corepack pnpm start
```

## Demo walkthrough

1. Open **Replay lab**. Seed `42` accepts three orders for one unit with cached stock. With selling rights, one order is accepted, two counters exhaust their local quota, and reconnection posts one receipt.
2. Start the **single-unit demo** in Inventory. Create two invitations. Open `/terminal/` in two separate browser profiles, enroll each counter, and grant the available unit to Counter A. Sync A and wait for **Offline shell ready** before disconnecting.
3. Take both counters offline. The first basket succeeds and persists a pending receipt. The other counter declines because its wallet has zero rights. Reload A while still offline, reconnect, and refresh the Inventory ledger after confirmation.
4. Open a **retail workspace** in a fresh manager profile for multi-item baskets, allocation forecasts, historical inventory and the investigator. In the lab, compare four strategies under the same skewed or changing demand. Export the seed and results as JSON.

The interface uses a locally hosted Instrument Sans font, responsive inventory layouts, visible keyboard focus, loading placeholders and reduced-motion-aware interactions. The offline shell caches the font alongside the application. UI decisions draw on [Material Design 3](https://m3.material.io/foundations/), [Apple's loading and motion guidance](https://developer.apple.com/design/human-interface-guidelines/loading) and [WCAG 2.2](https://www.w3.org/TR/WCAG22/).

For the full sequence and expected counts, see the [judge walkthrough](docs/JUDGE_DEMO.md).

## AI features

**Allocation forecasting** runs locally in TypeScript and needs no account or API key. Compare equal allocation, a historical mean, a trailing mean and an exponentially weighted forecast on the same chronological holdouts. The preview uses synthetic demand and the current free stock. A manager can approve the complete preview atomically, and stale previews are rejected. Counters receive the individual grants at their next sync.

**Inventory investigation** reads facts and event IDs from a consistent PostgreSQL snapshot. When a GPT provider is configured, the model picks a server-provided answer option with its evidence already attached. LastOnShelf validates the option and renders the answer, quantities and ledger links exclusively from server facts. A missing key, exhausted quota, unavailable model, unsupported question, or invalid selection falls back to verified facts. Checkout and replay never need a model.

The public sandbox at [https://lastonshelf.onrender.com](https://lastonshelf.onrender.com) stays in verified-facts mode. Judges can click **Investigate** there and read the recorded inventory. Live GPT answers are available only after you set up this repository on your own machine and add a server-side API key. Do not put a provider key on the public Render service.

### Use live GPT locally

1. Install Node.js 22.18 or newer, Corepack, and the PostgreSQL server binaries. Clone or unpack this repository.
2. Create a free key in [GroqCloud](https://console.groq.com/keys) and stay on the Free plan. Groq runs OpenAI's open-weight GPT-OSS model. The tier has shared request and token limits; [check your organization's quota](https://console.groq.com/docs/rate-limits).
3. Copy `.env.example` to `.env` if you do not already have that file. Keep `.env` untracked. Set:

   ```dotenv
   AI_PROVIDER=groq
   GROQ_API_KEY=<your-groq-key>
   AI_MODEL=openai/gpt-oss-20b
   ```

   Leave `AI_MODEL` blank to use that same default. For the optional paid OpenAI path, set `AI_PROVIDER=openai` and `OPENAI_API_KEY` instead. Leave `AI_MODEL` blank to use `gpt-5.4-mini`, or select a GPT model with Chat Completions Structured Outputs. Without an explicit provider, a configured Groq key takes precedence.
4. Build and verify the key against temporary synthetic data:

   ```sh
   corepack pnpm install --frozen-lockfile
   corepack pnpm build
   corepack pnpm test:ai
   ```

   `test:ai` checks five answers, including two phrasings for the grant, confirmed sales changing from zero to one, and an off-topic fallback. It also confirms investigations leave inventory unchanged.
5. Start the local GPT demo and open [localhost:3000](http://localhost:3000):

   ```sh
   corepack pnpm demo:ai
   ```

   The Inventory investigation panel should show **Model configured**. Ask the questions in the [judge walkthrough](docs/JUDGE_DEMO.md). The normal `corepack pnpm demo` never calls a model, even if a key exists.

Keep keys on the server and use synthetic data for this sandbox. The server uses [strict Structured Outputs](https://console.groq.com/docs/structured-outputs) and does not switch to a paid provider if Groq fails.

## Verify it

```sh
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
corepack pnpm exec playwright install --with-deps chromium --only-shell
node scripts/with-postgres.ts corepack pnpm test:integration
node scripts/with-postgres.ts corepack pnpm test:e2e
node scripts/benchmark.ts
node scripts/with-postgres.ts corepack pnpm bench:http
```

With an isolated database already running, set `TEST_DATABASE_URL` and use the test commands directly. CI defines the same checks with a PostgreSQL service, a Compose smoke job and a scheduled multi-seed replay. `/healthz` reports process liveness and `/readyz` returns HTTP 200 only when the database migration history matches the release. The public synthetic sandbox also limits retained workspaces and terminal enrollment records. [GitHub Actions PostgreSQL services](https://docs.github.com/en/actions/tutorials/use-containerized-services/create-postgresql-service-containers)

To run the optional live browser test with a configured API key and a built shell:

```sh
LIVE_AI_BROWSER=1 node scripts/with-postgres.ts corepack pnpm test:e2e tests/e2e/investigation-live.spec.ts
```

## Repository layout

| Path | Responsibility |
| ---- | -------------- |
| `apps/web` | Next.js PWA, IndexedDB wallets, interface and offline synchronization |
| `apps/api` | Fastify services, PostgreSQL migrations and transaction boundaries |
| `packages/domain` | Shared inventory rules and invariants |
| `packages/protocol` | Validated request and response contracts |
| `packages/simulator` | Seeded replay and allocation strategy evaluation |
| `tests` | Unit, integration and Chromium browser verification |
| `scripts` | Build, local demo, benchmarks and deployment checks |
| `docs` | Architecture, protocol, decisions and verified engineering results |

## Design and evidence

| Document                                               | Use                                                            |
| ------------------------------------------------------ | -------------------------------------------------------------- |
| [Product requirements](docs/PRODUCT.md)                | Workflows, scope, acceptance targets and AI features           |
| [Architecture](docs/ARCHITECTURE.md)                   | System context, containers, deployment, ownership and capacity |
| [System design](docs/SYSTEM_DESIGN.md)                 | Data model, transactions, sync API, enrollment and recovery    |
| [Trade-offs](docs/TRADEOFFS.md)                        | Decision records and engineering trade-offs                  |
| [Verification](docs/VERIFICATION.md)                   | Test matrix and automated test entry points                    |
| [Benchmarks](docs/BENCHMARKS.md)                       | Reproducible measurements and forecasting results              |
| [Security model](docs/SECURITY.md)                     | Scope, trust, failure modes and deployment boundaries          |
| [Build with Codex](docs/DELIVERY.md)                    | Eight development stages, release evidence and submission checklist |
| [Deployment](docs/DEPLOYMENT.md)                        | Render, Neon, Compose and hosted acceptance commands           |

The stock guarantee assumes trusted enrolled profiles with intact local data, one issuing authority and all sales using the same rights protocol. A partition can strand rights at an idle counter, and lost browser data can strand rights or destroy unuploaded receipts. The manager dashboard identifies its confirmed revision and reports what the cloud can observe.

## Contributing and license

For Codex-assisted release checks, invoke `$lastonshelf-verify`. The repository-local [verification skill](.agents/skills/lastonshelf-verify/SKILL.md) guides the existing local and hosted checks and records their observed scope.

See [CONTRIBUTING.md](CONTRIBUTING.md) for development, verification and issue-reporting guidance. LastOnShelf is released under the [MIT License](LICENSE). Third-party notices, including the bundled font license, remain in their respective files.

Developed for the GeeksforGeeks × OpenAI Build with Codex challenge. Codex supported planning, implementation, testing, review, documentation and release verification. Cursor assisted with the remaining implementation. See the [development workflow](docs/DELIVERY.md).
