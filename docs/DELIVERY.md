# Build with Codex

LastOnShelf was developed for the GeeksforGeeks × OpenAI Build with Codex One-Month Challenge. It demonstrates an offline retail inventory protocol that preserves stock bounds across network partitions, reconciles accepted sales after reconnect, and helps managers decide where to place selling rights.

[Live application](https://lastonshelf.onrender.com) · [Judge walkthrough](JUDGE_DEMO.md) · [Project source](https://github.com/rishabh0049/lastonshelf)

## Development workflow

The participant directed the project and its engineering decisions. Codex contributed from problem definition through release verification, including implementation of the offline inventory engine, replay, interface and automated tests. Cursor assisted with the remaining implementation. The participant deployed the application, and Codex independently reviewed and verified the deployed release. The project conversation and observed tool results are retained for the private evidence pack. The completed source was imported into this public repository in logical engineering phases on the publication date. Those commits record the publication sequence, and earlier development and verification dates are recorded in the project evidence.

| Stage | Actual work and evidence |
| ----- | ------------------------ |
| Understand | Defined the last-unit conflict, the offline safety requirement, the assumption of trusted device wallets and intentionally limited scope. [Product requirements](PRODUCT.md) |
| Plan | Designed the store authority, terminal wallets, conservation invariant, transaction boundaries, cursor ordering, retry protocol and failure matrix. Documented architecture and major trade-offs. [Architecture](ARCHITECTURE.md) · [System design](SYSTEM_DESIGN.md) · [Decisions](TRADEOFFS.md) |
| Build | Implemented the TypeScript/Fastify/PostgreSQL API, Next.js PWA, atomic IndexedDB checkout, seeded simulator and manager workflow. The release also includes atomic forecast approval and a bounded GPT investigator. [Application source](../apps) · [Shared packages](../packages) |
| Test | Exercised concurrency, offline browser restart, transactional rollback, duplicate deliveries and model fallback. The reviewed release passed 35 standard tests, 4,500 generated schedules and separate live model checks. [Verification](VERIFICATION.md) · [Tests](../tests) |
| Review | Reviewed protocol safety, recovery, security and the hosted application. Added a browser regression for forecast approval with a lost acknowledgment and validated both hosted retry workflows. [Security](SECURITY.md) · [Regression test](../tests/e2e/offline.spec.ts) |
| Document | Published setup commands, HLD, LLD, failure coverage, benchmark results and a reproducible judge walkthrough. [README](../README.md) · [Benchmarks](BENCHMARKS.md) · [Demo](JUDGE_DEMO.md) |
| Ship | Verified a clean source extraction, Docker deployment workflow and the HTTPS sandbox. Repackaged the runnable source archive with a checksum. [Deployment](DEPLOYMENT.md) · [Live demo](https://lastonshelf.onrender.com) |
| Automate | Configured CI for build, PostgreSQL and Chromium tests plus a scheduled multi-seed invariant replay. Both workflows passed on the original reviewed source. The public repository provides the [verification workflow](https://github.com/rishabh0049/lastonshelf/actions/workflows/ci.yml), [replay workflow](https://github.com/rishabh0049/lastonshelf/actions/workflows/replay.yml) and [workflow definitions](../.github/workflows). |

## Judging criteria

The organizer publishes the following five weighted criteria in the [challenge overview](https://www.geeksforgeeks.org/build-with-codex-access-code).

| Weight | Criterion | LastOnShelf evidence |
| ------ | --------- | -------------------- |
| 30% | Depth of the eight lifecycle stages | The development workflow above links requirements, design, source, tests, review, documentation, delivery and automation. |
| 25% | Appropriate Codex capabilities | Repository inspection, code editing, shell execution, web research, test-driven fixes, browser verification, artifact preparation and GitHub workflow verification are documented in the private evidence pack. `AGENTS.md` captures the domain-specific instructions. |
| 20% | Model and reasoning-effort discipline | The evidence pack records actual model identifiers, configured effort and available per-turn and per-response token usage. High effort was used throughout the recorded development, including some routine questions. |
| 15% | Working result and engineering quality | A live synthetic sandbox, clean runnable source, real PostgreSQL, 35 automated tests, 4,500 generated schedules and measured latency support the implementation. |
| 10% | Problem selection and originality | The project targets the shared last-unit problem under disconnected retail operation, using selling rights for safety and a reproducible comparison against cached stock. The underlying escrow technique is established. See [product requirements](PRODUCT.md) for the problem and scope. |

## Submission checklist

The checklist follows the submission form supplied by the participant and the [official challenge overview](https://www.geeksforgeeks.org/build-with-codex-access-code). Each project must be new, built individually within the one-month window and free of confidential code, real customer data and credentials. The project work recorded here began on 15 December 2026. The participant uses their own workshop date to determine the submission deadline. [Organizer event page](https://www.geeksforgeeks.org/build-with-codex) · [Submission form](https://docs.google.com/forms/d/e/1FAIpQLScmhNGybHj5MBDIqfYy_u_bZWBR7xec9_VbiInaSVbRYESVjg/viewform)

| Requirement | Status |
| ----------- | ------ |
| Individual project and authentic Codex usage | Documented in the workflow above and supported by the private evidence pack. The participant's use of Cursor is recorded. |
| GitHub source, meaningful commit history, `AGENTS.md` and automated tests | The public repository includes source, phased import history, [AGENTS.md](../AGENTS.md) and automated tests. |
| Working demo or runnable release with setup | Hosted demo and clean source archive verified. The local archive and checksum are in `dist/`. |
| Eight development stages and real automation | Documented above, with successful verification and manually dispatched replay runs linked. |
| Codex evidence pack, up to 10 MB per the supplied instructions | Private redacted PDF prepared with the project conversation, lifecycle and capability evidence, recorded timestamps, model and effort settings, per-response and per-turn usage, and verified engineering results. |
| Submission details | Confirm the applicable cutoff and enter participant details, public repository URL and live demo URL in the organizer form. |

The public sandbox uses synthetic data and verified-facts investigation. A live GPT recording or judge-controlled local setup can demonstrate the optional model using the [AI setup](../README.md#ai-features).
