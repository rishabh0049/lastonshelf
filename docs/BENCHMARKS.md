# Benchmarks

## Reproduce

```sh
node scripts/benchmark.ts
REPLAY_SEED=42191 REPLAY_RUNS=1500 corepack pnpm test tests/unit/simulator.test.ts
node scripts/with-postgres.ts corepack pnpm bench:http
BENCHMARK_BROWSER=1 node scripts/with-postgres.ts corepack pnpm test:e2e --grep 'measures 100'
```

The database runner creates and deletes an isolated cluster. The browser benchmark needs the built app and Playwright Chromium. The simulation benchmark regenerates its action schedule from the seed. All fixtures and demand are synthetic.

## Browser and database

Observed on 19 December 2026 from commit `2400b4d` with the reviewed test and documentation changes, using Node.js 24.24.0, PostgreSQL 14.25, Chromium 160.0.8195.19, WSL2 Linux 6.18.58.1 and 12 available CPU threads. Commands were `node scripts/with-postgres.ts corepack pnpm bench:http` and `BENCHMARK_BROWSER=1 node scripts/with-postgres.ts corepack pnpm test:e2e --grep 'measures 100'`.

| Measurement | Samples | p50 | p95 | p99 |
| ----------- | ------: | --: | --: | --: |
| Offline checkout, 5 lines | 100 | 12.90 ms | 18.70 ms | 20.30 ms |
| HTTP sale, 20 terminals in 10 one-second bursts | 200 | 104.02 ms | 211.92 ms | 254.49 ms |
| Exact HTTP sale replay | 20 | 63.73 ms | 112.14 ms | 116.43 ms |

The local database recorded exactly 220 new postings after the burst and 20-receipt backlog, with 20 additional duplicate requests. The sequential backlog took 177.02 ms. Both benchmarks reported zero failures. The HTTP load targets a single local store, including its write-lock contention. These loopback numbers characterize the declared workload and hardware. Hosted throughput and multi-replica saturation were outside the measurement.

## Seeded replay and allocation

On Node.js 24.24.0 in WSL2 Linux 6.18.58.1 with 12 available logical CPUs, the standalone `last-unit` benchmark ran 5,000 deterministic three-counter simulations in 70.07 ms after 100 warmup runs. It checked one posted escrow sale, zero excess escrow units and two excess cached-stock units on every run. This is an in-memory microbenchmark of one small fixture.

Seed `42` used 30 available rights at the start of each of 24 held-out windows. Training uses only earlier attempts. One constant-demand baseline and three estimates faced the same attempted demand. MAE is the per-counter mean absolute forecast error.

| Demand | Strategy        | Accepted units | Refused units | Unspent rights | Preventable refusals |      MAE |
| ------ | --------------- | -------------: | ------------: | -------------: | -------------------: | -------: |
| Skewed | Equal           |            566 |           350 |            154 |                  153 |     7.37 |
| Skewed | Historical mean |        **695** |           221 |             25 |                   24 | **2.45** |
| Skewed | Trailing mean   |            684 |           232 |             36 |                   35 |     2.67 |
| Skewed | Exponential     |            688 |           228 |             32 |                   31 |     2.66 |
| Shift  | Equal           |            559 |           343 |            161 |                  160 |     7.20 |
| Shift  | Historical mean |            545 |           357 |            175 |                  174 |     7.25 |
| Shift  | Trailing mean   |            655 |           247 |             65 |                   64 |     3.79 |
| Shift  | Exponential     |        **663** |           239 |             57 |                   56 | **3.37** |

No allocation strategy accepted excess units. The historical mean performed best on stable skew. Exponential weighting accepted 104 additional units compared with equal allocation when demand shifted. These are paired synthetic fixture differences. Preventable refusals use a one-SKU hindsight allocation bounded by actual demand and available stock.
