import { availableParallelism, platform, release, arch } from 'node:os';
import { performance } from 'node:perf_hooks';
import { evaluate, replayLastUnit } from '@lastonshelf/simulator';

const seed = Number(process.env.REPLAY_SEED ?? 42);
const repetitions = Number(process.env.BENCH_REPLAYS ?? 5000);
if (
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed > 0xffffffff ||
    !Number.isInteger(repetitions) ||
    repetitions < 1 ||
    repetitions > 100000
) {
    throw new Error('Use an unsigned 32-bit REPLAY_SEED and 1–100,000 BENCH_REPLAYS.');
}
for (let index = 0; index < 100; index += 1) replayLastUnit(index);
const start = performance.now();
for (let index = 0; index < repetitions; index += 1) {
    const run = replayLastUnit((seed + index) >>> 0);
    if (run.escrow.excess || run.escrow.posted !== 1 || run.stale.excess !== 2)
        throw new Error(`Replay invariant failed at seed ${run.seed}.`);
}
const elapsedMs = performance.now() - start;
const forecast = (['skew', 'shift'] as const).map((scenario) => {
    const { results, ...run } = evaluate(scenario, seed);
    return { ...run, results: results.map(({ windows: _windows, ...result }) => result) };
});
console.log(
    JSON.stringify(
        {
            node: process.version,
            platform: `${platform()} ${release()} ${arch()}`,
            availableCpuThreads: availableParallelism(),
            seed,
            repetitions,
            scenario: 'last-unit',
            elapsedMs,
            runsPerSecond: repetitions / (elapsedMs / 1000),
            forecast,
        },
        null,
        2,
    ),
);
