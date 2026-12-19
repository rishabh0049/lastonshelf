import assert from 'node:assert/strict';
import { availableParallelism, platform, release } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import type { Inventory } from '@lastonshelf/protocol';
import { createApp } from '../apps/api/src/app.ts';
import { connect, runMigrations } from '../apps/api/src/database.ts';

const database = process.env.TEST_DATABASE_URL;
if (!database) throw new Error('Set TEST_DATABASE_URL to a disposable database, or use scripts/with-postgres.ts.');
const { db, pool } = connect(database);
const origin = 'http://localhost:3000';
const app = await createApp({ db, origin, secret: 'fixture-only-lastonshelf-benchmark-secret' });

function distribution(times: number[]) {
    const sorted = times.toSorted((a, b) => a - b);
    const milliseconds = (fraction: number) => Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(2));
    return { samples: times.length, p50Ms: milliseconds(0.5), p95Ms: milliseconds(0.95), p99Ms: milliseconds(0.99) };
}

try {
    await runMigrations(pool);
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    type Session = { cookie?: string; installId?: string };
    async function call<T>(path: string, body?: object, session: Session = {}) {
        const response = await fetch(`${address}/api/v1${path}`, {
            method: body ? 'POST' : 'GET',
            body: body ? JSON.stringify(body) : undefined,
            headers: {
                origin,
                ...(body ? { 'content-type': 'application/json' } : {}),
                ...(session.cookie ? { cookie: session.cookie } : {}),
                ...(session.installId ? { 'x-lastonshelf-install': session.installId } : {}),
            },
        });
        const output = response.status === 204 ? undefined : await response.json();
        if (!response.ok) throw new Error(`Benchmark ${path} returned ${response.status}: ${JSON.stringify(output)}`);
        return { output: output as T, cookie: response.headers.getSetCookie()[0]?.split(';')[0] };
    }
    const workspace = await call<{ storeId: string }>('/demo/workspaces', { scenario: 'retail' });
    const root = `/stores/${workspace.output.storeId}`;
    const initial = (await call<Inventory>(`${root}/inventory`, undefined, workspace)).output;
    const { skuId, opening } = initial.stock[0];
    const sessions: Session[] = [];
    for (let index = 0; index < 20; index++) {
        const invite = await call<{ ticket: string; enrollmentId: string }>(
            `${root}/enrollment-invites`,
            { label: `Counter ${index + 1}`, operationId: crypto.randomUUID() },
            workspace,
        );
        const session = { ...(await call('/terminal/session', {})), installId: crypto.randomUUID() };
        await call(
            '/terminal/claim',
            { ticket: invite.output.ticket, installId: session.installId, claimId: crypto.randomUUID() },
            session,
        );
        await call(
            `${root}/grants`,
            {
                operationId: crypto.randomUUID(),
                skuId,
                enrollmentId: invite.output.enrollmentId,
                quantity: index === 0 ? 30 : 10,
            },
            workspace,
        );
        sessions.push(session);
    }
    const makeSale = (seq: number) => ({
        deviceSeq: String(seq),
        operationId: crypto.randomUUID(),
        occurredAt: new Date().toISOString(),
        lines: [{ skuId, quantity: 1 }],
    });
    const requests = Array.from({ length: 10 }, (_, round) =>
        sessions.map((session) => ({ session, sale: makeSale(round + 1) })),
    );
    const times: number[] = [];
    const benchmarkStart = performance.now();
    for (const [round, batch] of requests.entries()) {
        const wait = benchmarkStart + round * 1000 - performance.now();
        if (wait > 0) await delay(wait);
        await Promise.all(
            batch.map(async ({ session, sale }) => {
                const start = performance.now();
                await call('/terminal/sales', sale, session);
                times.push(performance.now() - start);
            }),
        );
    }
    const duplicateTimes: number[] = [];
    await Promise.all(
        requests[0].map(async ({ session, sale }) => {
            const start = performance.now();
            await call('/terminal/sales', sale, session);
            duplicateTimes.push(performance.now() - start);
        }),
    );
    const drainStart = performance.now();
    for (let offset = 0; offset < 20; offset++) await call('/terminal/sales', makeSale(offset + 11), sessions[0]);
    const drainMs = performance.now() - drainStart;
    const state = (await call<Inventory>(`${root}/inventory`, undefined, workspace)).output.stock[0];
    assert.equal(state.posted, 220);
    assert.equal(state.outstanding, 0);
    assert.equal(state.posted + state.unallocated, opening);
    const node = process.version;
    const postgres = (await pool.query(`SHOW server_version`)).rows[0].server_version;
    console.log(
        JSON.stringify(
            {
                node,
                postgres,
                platform: `${platform()} ${release()}`,
                availableCpuThreads: availableParallelism(),
                posting: { terminals: 20, bursts: 10, intervalMs: 1000, ...distribution(times) },
                duplicates: distribution(duplicateTimes),
                sequentialBacklog: { sales: 20, elapsedMs: Number(drainMs.toFixed(2)) },
                posted: state.posted,
                failures: 0,
            },
            null,
            2,
        ),
    );
} finally {
    await app.close();
    await pool.end();
}
