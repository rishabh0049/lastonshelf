# LastOnShelf

- Application entry points live in `apps/web` (Next.js PWA) and `apps/api` (Fastify). Shared domain rules, wire contracts and simulation live in `packages`. SQL migrations live in `apps/api/migrations`.
- Use TypeScript for application code, shared domain rules and the simulator. Use Node.js for server code.
- Read [product requirements](docs/PRODUCT.md) and [system design](docs/SYSTEM_DESIGN.md) before changing checkout, allocation or synchronization. Update the relevant design and acceptance criteria if a protocol decision changes.
- Keep local wallet debit, receipt and outbox insert in one IndexedDB transaction. Keep server balances, ledger and operation result in one PostgreSQL transaction. Preserve grant and sale deduplication across retries.
- Verify changes with `corepack pnpm typecheck`, `corepack pnpm test` and `corepack pnpm build`. Run `node scripts/with-postgres.ts corepack pnpm test:integration` and `node scripts/with-postgres.ts corepack pnpm test:e2e` for changes to inventory, synchronization or browser behavior. Use the [verification guide](docs/VERIFICATION.md) for the applicable regression and hosted checks.
- Use synthetic data in examples, tests and public demo workspaces. Keep secrets and private Codex evidence out of tracked files. Report observed results with their scope and verification command.
- Never stage or unstage Git changes.


## Code review rules

- Flag a retry path that can repeat a wallet credit, stock debit, receipt settlement, or write a second ledger event. Safe retries retain the operation identifier and original result.
- Flag a cursor or acknowledgment change that can skip an unseen committed operation or discard a pending receipt before authoritative confirmation.
- Flag behavior that reissues offline selling rights because a terminal is silent, or makes checkout depend on an AI provider. A partition can strand rights; it must not create stock.
