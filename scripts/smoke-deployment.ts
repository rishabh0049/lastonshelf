import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { ManagerDashboard } from '@lastonshelf/protocol';

const origin = new URL(process.argv[2] ?? 'http://localhost:3000').origin;
const createWorkspace = process.argv.includes('--workspace');

function request(path: string, init?: RequestInit) {
    return fetch(new URL(path, origin), {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
    });
}

async function ready() {
    const deadline = Date.now() + 60_000;
    let status: number | undefined;
    do {
        try {
            const response = await request('/readyz');
            status = response.status;
            if (response.ok && (await response.json()).status === 'ready') return;
            await response.body?.cancel().catch(() => undefined);
        } catch {
            // The process may not be listening yet or a proxy may still be starting.
        }
        await delay(1_000);
    } while (Date.now() < deadline);
    throw new Error(`/readyz did not report readiness (last HTTP status: ${status ?? 'not reachable'}).`);
}

await ready();
const health = await request('/healthz');
assert.equal(health.status, 200);
assert.deepEqual(await health.json(), { status: 'ok' });

for (const path of ['/', '/terminal/', '/replay/']) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('content-type') ?? '', /^text\/html\b/, path);
    assert.match(response.headers.get('content-security-policy') ?? '', /script-src 'self'.*'sha256-/, path);
    assert.match(await response.text(), /LastOnShelf/, path);
}
const worker = await request('/sw.js');
assert.equal(worker.status, 200);
assert.match(worker.headers.get('content-type') ?? '', /^text\/javascript\b/);
assert.equal(worker.headers.get('cache-control'), 'no-cache', 'The offline shell must be revalidated on update.');
const workerSource = await worker.text();
assert.match(workerSource, /lastonshelf-shell-/);
assert.ok(['"/"', '"/terminal/"', '"/replay/"'].every((path) => workerSource.includes(path)), 'App routes are in the offline shell.');

const anonymous = await request('/api/v1/demo/workspace');
assert.equal(anonymous.status, 401, 'Manager workspace lookup must require a session.');
assert.equal(anonymous.headers.get('cache-control'), 'no-store');
assert.equal((await anonymous.json()).code, 'session_required');

const createPath = '/api/v1/demo/workspaces';
const workspace = (writeOrigin: string) => request(createPath, {
    method: 'POST',
    headers: { origin: writeOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({ scenario: 'last-unit' }),
});
const rejectedOrigin = await workspace('https://lastonshelf-smoke.invalid');
assert.equal(rejectedOrigin.status, 403, 'The deployment must reject cross-origin writes.');
assert.equal((await rejectedOrigin.json()).code, 'invalid_origin');

if (createWorkspace) {
    const created = await workspace(origin);
    assert.equal(created.status, 201, 'The deployment must accept writes from its public origin.');
    const cookie = created.headers.getSetCookie().find((value) => /;\s*httponly(?:;|$)/i.test(value));
    assert.ok(cookie, 'Admission must issue an HttpOnly session cookie.');
    if (origin.startsWith('https:'))
        assert.ok(/;\s*secure(?:;|$)/i.test(cookie), 'HTTPS admission must issue a Secure session cookie.');
    const { storeId } = await created.json() as { storeId: string };
    const dashboard = await request(`/api/v1/stores/${storeId}/dashboard`, { headers: { cookie: cookie.split(';')[0] } });
    assert.equal(dashboard.status, 200, 'The new manager must be able to read the same workspace.');
    assert.equal(dashboard.headers.get('cache-control'), 'no-store');
    const { inventory } = await dashboard.json() as ManagerDashboard;
    assert.equal(inventory.storeId, storeId);
    assert.equal(inventory.stock.length, 1);
    const { opening, unallocated, outstanding, posted } = inventory.stock[0];
    assert.deepEqual({ opening, unallocated, outstanding, posted }, { opening: 1, unallocated: 1, outstanding: 0, posted: 0 });
}

console.log(`Deployment smoke passed at ${origin}: health, secure shell, offline asset, API isolation${createWorkspace ? ', and synthetic workspace' : ''}.`);
