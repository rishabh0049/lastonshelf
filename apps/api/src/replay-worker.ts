import { parentPort, workerData } from 'node:worker_threads';
import { runReplay } from '@lastonshelf/simulator';

const input = workerData as { scenario: Parameters<typeof runReplay>[0]; seed: number };
parentPort?.postMessage(runReplay(input.scenario, input.seed));
