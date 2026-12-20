import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import type { Inventory, LedgerPage, Provisioned } from '@lastonshelf/protocol';

async function shellControlled(page: Page) {
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await expect(page.getByText('Offline shell ready', { exact: true })).toBeVisible();
}

async function invite(page: Page, name: string) {
    const field = page.getByLabel('Invite code');
    const previous = (await field.count()) ? await field.inputValue() : '';
    await page.getByLabel('Counter name').fill(name);
    await page.getByRole('button', { name: 'Create invite' }).click();
    await expect(field).toHaveValue(/^[A-Za-z0-9_-]{43}$/);
    if (previous) await expect(field).not.toHaveValue(previous);
    return field.inputValue();
}

async function provision(page: Page, origin: string, code: string, name: string) {
    await page.goto(`${origin}/terminal/`);
    await page.getByLabel('Invite code').fill(code);
    await page.getByRole('button', { name: 'Enroll counter' }).click();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    await shellControlled(page);
}

test('a manager can recover an existing workspace after a failed dashboard request', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Start single-unit demo' }).click();
    await expect(page.getByRole('heading', { name: 'Store inventory' })).toBeVisible();
    const { storeId } = await (await page.request.get('/api/v1/demo/workspace')).json();
    await page.route('**/api/v1/stores/*/dashboard', (route) =>
        route.fulfill({ status: 503, json: { code: 'temporarily_unavailable', message: 'Synthetic availability fixture' } }),
    );
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Workspace unavailable' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start retail workspace' })).toHaveCount(0);
    await page.unroute('**/api/v1/stores/*/dashboard');
    await page.getByRole('button', { name: 'Retry workspace' }).click();
    await expect(page.getByRole('heading', { name: 'Store inventory' })).toBeVisible();
    expect(await (await page.request.get('/api/v1/demo/workspace')).json()).toEqual({ storeId });
});

test('counter and ledger labels render hostile markup as text without executing it', async ({ page, browser, baseURL }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Start single-unit demo' }).click();
    await expect(page.getByRole('heading', { name: 'Store inventory' })).toBeVisible();
    const label = '<img src=x onerror="window.__losXss=1">';
    const code = await invite(page, label);
    const context = await browser.newContext();
    try {
        const counter = await context.newPage();
        await provision(counter, baseURL!, code, label);
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await expect(page.locator('#counters').getByRole('listitem').getByText(label, { exact: true })).toBeVisible();
        await page.locator('#ledger').getByRole('listitem').filter({ hasText: 'Counter enrolled' })
            .getByRole('button', { name: 'Open event' }).click();
        const event = page.getByRole('region', { name: 'Selected ledger event' });
        await event.getByText('Event data', { exact: true }).click();
        await expect(event.locator('pre')).toContainText(JSON.stringify(label));
        for (const target of [page, counter]) {
            await expect(target.locator('img[src="x"]')).toHaveCount(0);
            expect(await target.evaluate(() => '__losXss' in window)).toBe(false);
        }
    } finally {
        await context.close();
    }
});

test('a rejected invite can be replaced and clearing a funded counter wallet cannot restore rights', async ({
    page,
    browser,
    baseURL,
}) => {
    const origin = baseURL!;
    await page.goto('/');
    await page.getByRole('button', { name: 'Start single-unit demo' }).click();
    await expect(page.getByRole('heading', { name: 'Store inventory' })).toBeVisible();
    const { storeId } = await (await page.request.get('/api/v1/demo/workspace')).json();
    const root = `/api/v1/stores/${storeId}`;
    const rejected = await invite(page, 'Revoked invite');
    const { enrollments }: Inventory = await (await page.request.get(`${root}/inventory`)).json();
    const revoked = await page.request.post(`${root}/enrollments/${enrollments[0].id}/state`, {
        headers: { origin },
        data: { operationId: crypto.randomUUID(), state: 'revoked' },
    });
    expect(revoked.status()).toBe(200);
    const context = await browser.newContext();
    try {
        const counter = await context.newPage();
        await counter.goto(`${origin}/terminal/`);
        await counter.getByLabel('Invite code').fill(rejected);
        await counter.getByRole('button', { name: 'Enroll counter' }).click();
        await expect(counter.getByRole('main').getByRole('alert')).toContainText('already has an enrollment');
        await expect(counter.getByLabel('Invite code')).toBeVisible();
        await provision(counter, origin, await invite(page, 'Funded counter'), 'Funded counter');
        const current: Inventory = await (await page.request.get(`${root}/inventory`)).json();
        const funded = current.enrollments.find(({ label }) => label === 'Funded counter')!;
        const granted = await page.request.post(`${root}/grants`, {
            headers: { origin },
            data: {
                operationId: crypto.randomUUID(),
                enrollmentId: funded.id,
                skuId: current.stock[0].skuId,
                quantity: 1,
            },
        });
        expect(granted.status()).toBe(201);
        await counter.getByRole('button', { name: 'Sync now' }).click();
        await expect(counter.getByText('1 available here', { exact: false })).toBeVisible();
        await counter.close();
        const fresh = await context.newPage();
        const devtools = await context.newCDPSession(fresh);
        await devtools.send('Storage.clearDataForOrigin', { origin, storageTypes: 'indexeddb' });
        await devtools.detach();
        await context.setOffline(true);
        await fresh.goto(`${origin}/terminal/`);
        await expect(fresh.getByRole('heading', { name: 'Set up a counter' })).toBeVisible();
        await expect(fresh.getByRole('button', { name: 'Accept order' })).toHaveCount(0);
        await context.setOffline(false);
        await provision(fresh, origin, await invite(page, 'Replacement counter'), 'Replacement counter');
        await expect(fresh.getByText('0 available here', { exact: false })).toBeVisible();
        const after: Inventory = await (await page.request.get(`${root}/inventory`)).json();
        expect(after.stock[0]).toMatchObject({ unallocated: 0, outstanding: 1, posted: 0 });
        expect(after.budgets).toEqual([expect.objectContaining({ enrollmentId: funded.id, outstanding: 1 })]);
    } finally {
        await context.close();
    }
});

test('isolated counters and racing tabs uphold one right across offline restart and a lost acknowledgment', async ({
    browser,
    page,
    baseURL,
}) => {
    const origin = baseURL!;
    const temporaryProfile = await mkdtemp(join(tmpdir(), 'lastonshelf-browser-'));
    let counterA: BrowserContext | undefined;
    const counterB = await browser.newContext();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (event) => {
        if (event.type() === 'error' && /content security policy/i.test(event.text())) errors.push(event.text());
    });
    try {
        await page.goto('/');
        await page.getByRole('button', { name: 'Start single-unit demo' }).click();
        await expect(page.getByRole('heading', { name: 'Store inventory' })).toBeVisible();
        counterA = await chromium.launchPersistentContext(temporaryProfile, { headless: true });
        const [a] = counterA.pages();
        const b = await counterB.newPage();
        await provision(a, origin, await invite(page, 'Counter A'), 'Counter A');
        await provision(b, origin, await invite(page, 'Counter B'), 'Counter B');
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await page.getByLabel('Active counter').selectOption({ label: 'Counter A' });
        await page.getByRole('button', { name: 'Grant rights' }).click();
        await expect(page.getByText('Selling rights allocated.', { exact: false })).toBeVisible();
        await a.getByRole('button', { name: 'Sync now' }).click();
        await expect(a.getByText('1 available here', { exact: false })).toBeVisible();
        await expect(b.getByText('0 available here', { exact: false })).toBeVisible();

        const another = await counterA.newPage();
        await another.goto(`${origin}/terminal/`);
        await expect(another.getByText('1 available here', { exact: false })).toBeVisible();
        await Promise.all([counterA.setOffline(true), counterB.setOffline(true)]);
        for (const terminal of [a, another, b])
            await terminal.getByRole('button', { name: 'Add Trail Bottle' }).click();
        await Promise.all(
            [a, another, b].map((terminal) => terminal.getByRole('button', { name: 'Accept order' }).click()),
        );
        await expect(b.getByRole('main').getByRole('alert')).toHaveText(
            'This counter can sell 0 more units of Trail Bottle right now.',
        );
        for (const terminal of [a, another]) {
            await expect(terminal.getByText('Pending sync', { exact: true })).toHaveCount(1);
            await expect(terminal.getByText('0 available here', { exact: false })).toBeVisible();
        }
        const { storeId } = await (await page.request.get('/api/v1/demo/workspace')).json();
        const base = `/api/v1/stores/${storeId}`;
        const before: Inventory = await (await page.request.get(`${base}/inventory`)).json();
        expect(before.stock[0]).toMatchObject({ unallocated: 0, outstanding: 1, posted: 0 });

        await counterA.close();
        counterA = await chromium.launchPersistentContext(temporaryProfile, { headless: true });
        await counterA.setOffline(true);
        const [restarted] = counterA.pages();
        await restarted.goto(`${origin}/terminal/`);
        await expect(restarted.getByRole('heading', { name: 'Counter A', exact: true })).toBeVisible();
        await expect(restarted.getByText('Pending sync', { exact: true })).toHaveCount(1);
        await expect(restarted.getByText('0 available here', { exact: false })).toBeVisible();

        const replies: string[] = [];
        const payloads: (string | null)[] = [];
        await restarted.route('**/api/v1/terminal/sales', async (route) => {
            payloads.push(route.request().postData());
            const response = await route.fetch();
            replies.push(await response.text());
            if (replies.length === 1) await route.abort('connectionreset');
            else await route.fulfill({ response });
        });
        await counterA.setOffline(false);
        await expect(restarted.getByText('Confirmed', { exact: true })).toBeVisible({ timeout: 12_000 });
        expect(payloads.length).toBe(2);
        expect(payloads[0]).toBe(payloads[1]);
        expect(JSON.parse(replies[0])).toEqual(JSON.parse(replies[1]));
        const after: Inventory = await (await page.request.get(`${base}/inventory`)).json();
        const ledger: LedgerPage = await (await page.request.get(`${base}/ledger?after=0`)).json();
        expect(after.stock[0]).toMatchObject({ unallocated: 0, outstanding: 0, posted: 1 });
        expect(ledger.events.filter(({ kind }) => kind === 'sale')).toHaveLength(1);
        const saleRevision = ledger.events.find(({ kind }) => kind === 'sale')!.revision;
        await page.getByRole('button', { name: 'Investigate' }).click();
        await page.getByRole('button', { name: `Event ${saleRevision}`, exact: true }).click();
        await expect(page.getByRole('region', { name: 'Selected ledger event' })).toContainText('Receipt posted');
        expect(errors).toEqual([]);
        if (process.env.SHOWCASE_DIR) {
            await page.reload();
            await expect(page.getByRole('heading', { name: 'Store inventory' })).toBeVisible();
            await page.screenshot({ path: join(process.env.SHOWCASE_DIR, 'inventory.png'), fullPage: true });
            await restarted.screenshot({ path: join(process.env.SHOWCASE_DIR, 'counter.png'), fullPage: true });
        }
    } finally {
        await counterA?.close();
        await counterB.close();
        await rm(temporaryProfile, { recursive: true, force: true });
    }
});

test('forecast approval retries a lost response and delivers each grant once', async ({ page, browser, baseURL }) => {
    const counters = await Promise.all([browser.newContext(), browser.newContext()]);
    try {
        await page.goto('/');
        await page.getByRole('button', { name: 'Start retail workspace' }).click();
        await expect(page.getByRole('heading', { name: 'Store inventory' })).toBeVisible();
        const [a, b] = await Promise.all(counters.map((context) => context.newPage()));
        await provision(a, baseURL!, await invite(page, 'Forecast A'), 'Forecast A');
        await provision(b, baseURL!, await invite(page, 'Forecast B'), 'Forecast B');
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await page.getByLabel('Forecast item').selectOption({ label: 'Trail Bottle' });
        const { storeId } = await (await page.request.get('/api/v1/demo/workspace')).json();
        const base = `/api/v1/stores/${storeId}`;
        const before: Inventory = await (await page.request.get(`${base}/inventory`)).json();
        const item = before.stock.find(({ label }) => label === 'Trail Bottle')!;
        const previewResponse = page.waitForResponse((response) =>
            response.url().endsWith('/allocation-preview') && response.ok(),
        );
        await page.getByRole('button', { name: 'Preview allocation' }).click();
        const preview = await (await previewResponse).json();
        const approve = page.getByRole('button', { name: 'Approve and allocate all' });
        await expect(approve).toBeEnabled();

        const attempts: (string | null)[] = [];
        const outcomes: unknown[] = [];
        await page.route('**/api/v1/stores/*/allocation-approvals', async (route) => {
            attempts.push(route.request().postData());
            const response = await route.fetch();
            outcomes.push(await response.json());
            expect(response.status()).toBe(201);
            if (attempts.length === 1) await route.abort('connectionreset');
            else await route.fulfill({ response });
        });
        await approve.click();
        await expect.poll(() => attempts.length).toBe(1);
        await expect(approve).toBeEnabled();
        await approve.click();
        await expect(page.getByText(/selling rights allocated across 2 counters/)).toBeVisible();
        expect(attempts).toHaveLength(2);
        expect(attempts[0]).toBe(attempts[1]);
        expect(outcomes[0]).toEqual(outcomes[1]);

        const after: Inventory = await (await page.request.get(`${base}/inventory`)).json();
        expect(after.stock.find(({ skuId }) => skuId === item.skuId)).toMatchObject({
            unallocated: 0,
            outstanding: item.unallocated,
            posted: 0,
        });
        for (const [terminal, label] of [[a, 'Forecast A'], [b, 'Forecast B']] as const) {
            const { quantity } = preview.grants.find((grant: { label: string }) => grant.label === label);
            await terminal.getByRole('button', { name: 'Sync now' }).click();
            await expect(terminal.getByText(`${quantity} available here`, { exact: false })).toBeVisible();
        }
        const ledger: LedgerPage = await (await page.request.get(`${base}/ledger?after=0`)).json();
        expect(ledger.events.filter(({ kind }) => kind === 'grant')).toHaveLength(2);
    } finally {
        await Promise.all(counters.map((context) => context.close()));
    }
});

test('the replay and history UI expose reproducible outcomes and historical stock', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Start retail workspace' }).click();
    await expect(page.getByRole('heading', { name: 'Store inventory' })).toBeVisible();
    await expect(page.getByRole('row', { name: /Trail Bottle/ })).toBeVisible();
    await page.getByRole('button', { name: 'Investigate' }).click();
    await expect(page.getByText('Verified facts', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'Reconstruct' }).click();
    await expect(page.getByText('Stock as recorded at revision 1')).toBeVisible();
    await page.getByRole('link', { name: 'Replay lab' }).click();
    await page.getByLabel('Scenario').selectOption('shift');
    await page.getByRole('button', { name: 'Run replay' }).click();
    await expect(page.getByText('Server worker run · Seed 42')).toBeVisible();
    await expect(page.getByRole('row', { name: /Exponentially weighted/ })).toBeVisible();
    await page.getByRole('slider', { name: 'Held-out window' }).press('End');
    await expect(page.getByText('Window 36 ·', { exact: false })).toBeVisible();
    if (process.env.SHOWCASE_DIR)
        await page.screenshot({ path: join(process.env.SHOWCASE_DIR, 'replay.png'), fullPage: true });
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export run' }).click();
    expect((await download).suggestedFilename()).toBe('lastonshelf-shift-42.json');
});

test('posts a two-item offline basket and keeps a later reconciliation pause across offline reload', async ({
    browser,
    page,
    baseURL,
}) => {
    const origin = baseURL!;
    await page.goto('/');
    await page.getByRole('button', { name: 'Start retail workspace' }).click();
    await expect(page.getByRole('heading', { name: 'Store inventory' })).toBeVisible();
    const { storeId } = await (await page.request.get('/api/v1/demo/workspace')).json();
    const root = `/api/v1/stores/${storeId}`;
    const { stock }: Inventory = await (await page.request.get(`${root}/inventory`)).json();
    const context = await browser.newContext();
    try {
        const terminal = await context.newPage();
        await provision(terminal, origin, await invite(page, 'Reconciliation counter'), 'Reconciliation counter');
        const { enrollments }: Inventory = await (await page.request.get(`${root}/inventory`)).json();
        for (const [index, item] of stock.slice(0, 2).entries()) {
            const response = await page.request.post(`${root}/grants`, {
                headers: { origin },
                data: {
                    enrollmentId: enrollments[0].id,
                    skuId: item.skuId,
                    operationId: crypto.randomUUID(),
                    quantity: index === 0 ? 3 : 1,
                },
            });
            expect(response.status()).toBe(201);
        }
        await terminal.getByRole('button', { name: 'Sync now' }).click();
        await expect(terminal.getByText('3 available here', { exact: false })).toBeVisible({ timeout: 20_000 });
        await context.setOffline(true);
        for (const item of stock.slice(0, 2)) await terminal.getByRole('button', { name: `Add ${item.label}` }).click();
        await terminal.getByRole('button', { name: 'Accept order' }).click();
        await expect(terminal.getByText('Pending sync', { exact: true })).toBeVisible();
        await context.setOffline(false);
        await expect(terminal.getByText('Confirmed', { exact: true })).toBeVisible();
        const after: Inventory = await (await page.request.get(`${root}/inventory`)).json();
        expect(after.stock.slice(0, 2).map(({ posted }) => posted)).toEqual([1, 1]);

        let rejections = 0;
        await terminal.route('**/api/v1/terminal/sales', async (route) => {
            rejections += 1;
            await route.fulfill({
                status: 409,
                json: { code: 'budget_mismatch', message: 'Synthetic fixture rejection' },
            });
        });
        await terminal.getByRole('button', { name: `Add ${stock[0].label}` }).click();
        await terminal.getByRole('button', { name: 'Accept order' }).click();
        await expect(terminal.getByText('Needs reconciliation', { exact: true })).toBeVisible({ timeout: 20_000 });
        await expect(terminal.getByRole('button', { name: `Add ${stock[0].label}` })).toBeDisabled();
        await context.setOffline(true);
        await terminal.close();
        const reopened = await context.newPage();
        await reopened.goto(`${origin}/terminal/`);
        await expect(reopened.getByText('1 available here', { exact: false })).toBeVisible();
        await expect(reopened.getByRole('main').getByRole('alert')).toHaveText(/Review the rejected receipt/);
        await expect(reopened.getByRole('button', { name: `Add ${stock[0].label}` })).toBeDisabled();
        await expect(reopened.getByText('Needs reconciliation', { exact: true })).toHaveCount(1);
        expect(rejections).toBe(1);

        let uploadsAfterRestart = 0;
        await reopened.route('**/api/v1/terminal/sales', async (route) => {
            uploadsAfterRestart += 1;
            await route.abort();
        });
        await context.setOffline(false);
        await expect(reopened.getByText('Receipt needs reconciliation', { exact: true })).toBeVisible();
        expect(uploadsAfterRestart).toBe(0);
    } finally {
        await context.close();
    }
});

test('the manager opens a long ledger on the latest receipt and loads older events in place', async ({
    browser,
    page,
    baseURL,
}) => {
    const origin = baseURL!;
    const headers = { origin };
    await page.goto('/');
    await page.getByRole('button', { name: 'Start retail workspace' }).click();
    await expect(page.getByRole('heading', { name: 'Store inventory' })).toBeVisible();
    const { storeId } = await (await page.request.get('/api/v1/demo/workspace')).json();
    const root = `/api/v1/stores/${storeId}`;
    const { stock }: Inventory = await (await page.request.get(`${root}/inventory`)).json();
    const code = await invite(page, 'Long ledger counter');
    const context = await browser.newContext({ baseURL: origin });
    try {
        const installId = crypto.randomUUID();
        expect(
            (await context.request.post('/api/v1/terminal/session', { headers, data: { installId } })).status(),
        ).toBe(204);
        const claim = await context.request.post('/api/v1/terminal/claim', {
            headers,
            data: { ticket: code, installId, claimId: crypto.randomUUID() },
        });
        expect(claim.status()).toBe(200);
        const { enrollmentId }: Provisioned = await claim.json();
        const { skuId } = stock[0];
        const grant = await page.request.post(`${root}/grants`, {
            headers,
            data: { enrollmentId, skuId, operationId: crypto.randomUUID(), quantity: 101 },
        });
        expect(grant.status()).toBe(201);
        for (let index = 1; index <= 101; index += 1) {
            const receipt = await context.request.post('/api/v1/terminal/sales', {
                headers: { ...headers, 'x-lastonshelf-install': installId },
                data: {
                    operationId: crypto.randomUUID(),
                    deviceSeq: String(index),
                    occurredAt: new Date().toISOString(),
                    lines: [{ skuId, quantity: 1 }],
                },
            });
            expect(receipt.status()).toBe(200);
        }
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        const ledger = page.locator('.ledger li .pill');
        await expect(page.getByText('Revision 105', { exact: true })).toBeVisible();
        await expect(ledger.first()).toHaveText('105');
        await expect(ledger.last()).toHaveText('6');
        await page.getByRole('button', { name: 'Load older events' }).click();
        await expect(ledger.first()).toHaveText('105');
        await expect(ledger.last()).toHaveText('1');
        await expect(page.getByRole('button', { name: 'Load older events' })).toHaveCount(0);
    } finally {
        await context.close();
    }
});
