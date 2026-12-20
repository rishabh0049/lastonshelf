import { Worker } from 'node:worker_threads';
import type { runReplay } from '@lastonshelf/simulator';
import { RequestError } from './errors.ts';

export function replayRunner(maxActive = 2) {
    let active = 0;
    return async (scenario: Parameters<typeof runReplay>[0], seed: number): Promise<ReturnType<typeof runReplay>> => {
        if (active >= maxActive)
            throw new RequestError(429, 'replay_busy', 'Replay capacity is busy. Try again shortly.', true);
        active += 1;
        let worker: Worker | undefined;
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
            const running = new Worker(new URL('./replay-worker.ts', import.meta.url), {
                workerData: { scenario, seed },
                env: {},
                resourceLimits: { maxOldGenerationSizeMb: 48, stackSizeMb: 4 },
            });
            worker = running;
            return await new Promise((resolve, reject) => {
                timeout = setTimeout(() => {
                    reject(new RequestError(503, 'replay_timeout', 'The replay exceeded its time limit.', true));
                }, 5_000);
                running.once('message', resolve);
                running.once('error', reject);
                running.once('exit', (code) => {
                    reject(new Error(`Replay worker exited before replying (${code}).`));
                });
            });
        } finally {
            clearTimeout(timeout);
            try {
                await worker?.terminate();
            } finally {
                active -= 1;
            }
        }
    };
}
