# High-level design

## System context

```mermaid
flowchart LR
    Manager[Store manager] -->|Enroll counters, allocate, investigate| LOS[LastOnShelf]
    Cashier[Cashier] -->|Reserve an item and issue a receipt| LOS
    Judge[Judge] -->|Replay synthetic scenarios| LOS
    LOS -.->|P1 authorized facts and references| Model[Groq GPT-OSS or OpenAI API]
```

LastOnShelf manages synthetic orders for one store per workspace. Every channel uses a terminal wallet to reserve stock. Each enrolled browser profile owns an exclusive portion of available stock. Once its wallet is funded, the profile can sell without the network. A central authority issues rights and records uploads after reconnect. [Bounded-counter research](https://arxiv.org/abs/1503.09052), [C4 diagram guide](https://c4model.com/diagrams)

## Containers

```mermaid
flowchart LR
    subgraph Device[Trusted terminal browser profile]
        Terminal[Next.js PWA terminal]
        Local[(IndexedDB via Dexie)]
        Shell[(Versioned app shell cache)]
        Terminal -->|Atomic checkout and sync checkpoints| Local
        Terminal -->|Offline document and assets| Shell
    end
    Manager[Manager and replay UI] -->|Same-origin HTTPS JSON| API[Fastify application]
    Terminal <-->|Provision, push sales, pull grants| API
    API -->|Drizzle and PostgreSQL transactions| DB[(PostgreSQL)]
    API -->|Bounded isolated jobs| Replay[Node worker threads]
    API -.->|P1 investigation| Model[Groq GPT-OSS or OpenAI API]
```

| Component            | Ownership                                                                                                                                                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/web`           | Next.js static export with React and Tailwind. Fixed routes, a service worker for the shell and Dexie for enrollment, wallets, receipts and queued uploads. Manager and replay UI issue same-origin API calls from the browser.                                                      |
| `apps/api`           | Fastify, Zod at request boundaries, Drizzle SQL and explicit PostgreSQL transaction control. Modules for provisioning, allocation, sale posting, ledger reads, simulations and the optional investigator. Serves `/api/v1` and only files named in the generated web asset manifest. |
| `packages/domain`    | Pure TypeScript rules and checked value types shared by terminal, server and replay. Storage adapters, auth, clocks, and network delivery are external to the rules.                                                                                                                 |
| `packages/protocol`  | Versioned request and response schemas and canonical encodings. The boundary adapter translates validated wire data into domain commands.                                                                                                                                            |
| `packages/simulator` | Discrete-event scheduler with a versioned seed format, explicit delivery faults, an independent test oracle and strategy evaluation. Live replay runs through the same domain transitions via in-memory adapters.                                                                    |

The UI can change layout or refresh while IndexedDB owns checkout correctness. `BroadcastChannel` may refresh another tab’s view. IndexedDB transactions and database constraints enforce shared-wallet behavior. Screens query actual state after reload. [Next.js static exports](https://nextjs.org/docs/app/guides/static-exports), [IndexedDB](https://www.w3.org/TR/IndexedDB/), [Dexie transactions](<https://dexie.org/docs/Dexie/Dexie.transaction()>)

## Deployment

```mermaid
flowchart TB
    Browsers[Provisioned terminal and manager browsers]
    Browsers -->|HTTPS for hosted demo| TLS[TLS ingress]
    TLS --> App[Single app container serving static PWA and Fastify]
    App -->|Private database connection| Database[(Persistent PostgreSQL)]
    App -->|Worker thread, same process deployment| Simulation[Replay runner]
    App -.->|Outbound HTTPS and server secret| Model[Groq GPT-OSS or OpenAI API]
```

The application supports Compose and a direct `DATABASE_URL`. Corepack pins pnpm. Local verification uses an isolated PostgreSQL 14.25 instance, and the GitHub workflows use a PostgreSQL 18 service. Any hosted deployment is a synthetic sandbox with unique store IDs and workspace-scoped sessions. Keep the database private and credentials in deployment secrets. The investigator optionally calls the configured provider (Groq GPT-OSS or OpenAI); without a usable result it returns verified facts. Foreground polling and browser events trigger sync. [Service workers](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers), [Node worker threads](https://nodejs.org/api/worker_threads.html)

## Trust boundaries and outage behavior

| Boundary or fault       | Behavior                                                                                                                                                                                                                                                                                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser ↔ server        | Same-origin HTTPS in the hosted deployment. Authenticate role and database scope for every protected request. Use HttpOnly, SameSite session cookies, reject foreign origins on state-changing requests and exclude API responses from the service worker cache.                                                                                        |
| Device wallet           | The browser is trusted and its state must remain intact across usage. A cloned or restored wallet can spend the same rights twice. The server can reject excess uploads and surface a discrepancy; it cannot undo fulfillment.                                                                                                                          |
| Network or cloud outage | Provisioned counters spend existing rights. Provisioning, new grants, cloud ledger reads and investigator calls wait. Local status shows queued receipts. A timeout affects connection status only.                                                                                                                                                     |
| Browser storage failure | Provisioning checks IndexedDB and reports persistent storage status. If initialization or the checkout transaction fails, display a storage error and issue no receipt. Missing enrollment metadata requires online enrollment or recovery of a partially completed existing claim. A cleared profile cannot restore an old wallet from server budgets. |
| Manager visibility      | Read counts and events at an identified server revision. Display last confirmed terminal contact and allow an unknown number of offline receipts. A simulator may inspect its virtual wallets and delivery queue directly.                                                                                                                              |
| Workers and AI          | Length, quantity, execution time and concurrency are capped. Simulation state stays separate from store writes. Only scoped facts enter the investigator. Server outputs resolve event references within the same store.                                                                                                                                |
| Lost or retired device  | Keep its outstanding rights earmarked. Remaining rights never become free automatically. A replacement gets its own enrollment and starts at zero.                                                                                                                                                                                                      |

Caching the shell makes a cold offline reload possible once installation has completed. Browser eviction can remove both the shell and the terminal database. Test cancellation, storage loss and upgrade behavior against the real browser. [Browser storage and eviction](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)

## Capacity assumptions

The starting design envelope is 20 enrolled terminals, 500 immutable SKUs and 6 completed baskets per minute per terminal in a single store. That is 2 sales per second sustained if all terminals are active. A provisional 10× reconnect burst is 20 sale uploads per second. A 30-minute outage at the sustained rate creates up to 3,600 queued baskets across the store before stock constraints; at a 32 KiB maximum request size this is a conservative transport upper bound of roughly 113 MiB across all uploads. Typical basket bodies should be far smaller. These figures size the first tests.

The API limits checkout to 20 distinct SKUs and ledger pages to 200 events. A replay accepts only the three fixed fixture families and a 32-bit seed. At most two replay workers run concurrently, each with a 48 MiB worker heap limit and a five-second execution deadline. HTTP rate limits, the 64-operation concurrent backend gate and model budgets are process-local. Provider calls are disabled for the public demo. Revisit store-wide write serialization if measured contention misses the target. [Benchmarks](BENCHMARKS.md)

The public sandbox admits up to 500 retained workspaces and 2,000 unbound terminal sessions. Each admission class has a separate transaction advisory lock, so the cap holds across API replicas and ordinary inventory writes remain independent of admission. Each synthetic workspace also bounds its retained manager command history and terminal reconciliation rejections, while exact retries and separate terminal scopes remain available as described in the system design. Expiry cleanup releases capacity. Health checks validate the database's exact migration manifest before an instance advertises readiness.
