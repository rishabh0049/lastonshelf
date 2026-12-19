import { expect, test } from '@playwright/test';
import type { Inventory } from '@lastonshelf/protocol';

test('measures 100 five-line offline checkouts through the committed receipt UI', async ({
    page,
    context,
    browser,
    baseURL,
}) => {
    test.setTimeout(180_000);
    const origin = baseURL!;
    const headers = { origin };
    const workspace = await page.request.post('/api/v1/demo/workspaces', { headers, data: { scenario: 'retail' } });
    expect(workspace.status()).toBe(201);
    const { storeId } = await workspace.json();
    const root = `/api/v1/stores/${storeId}`;
    const invite = await page.request.post(`${root}/enrollment-invites`, {
        headers,
        data: { operationId: crypto.randomUUID(), label: 'Benchmark counter' },
    });
    expect(invite.status()).toBe(201);
    const { ticket, enrollmentId } = await invite.json();
    await page.goto('/terminal/');
    await page.getByLabel('Invite code').fill(ticket);
    await page.getByRole('button', { name: 'Enroll counter' }).click();
    await expect(page.getByRole('heading', { name: 'Benchmark counter' })).toBeVisible();
    const inventory: Inventory = await (await page.request.get(`${root}/inventory`)).json();
    for (const { skuId } of inventory.stock) {
        const debit = await page.request.post(`${root}/grants`, {
            headers,
            data: { operationId: crypto.randomUUID(), enrollmentId, skuId, quantity: 105 },
        });
        expect(debit.status()).toBe(201);
    }
    await page.getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByText('105 available here', { exact: false })).toHaveCount(5);
    await context.setOffline(true);
    const timings: number[] = [];
    for (let order = 1; order <= 105; order += 1) {
        for (const { label } of inventory.stock)
            await page.getByRole('button', { name: `Add ${label}`, exact: true }).click();
        // Capture in-browser time, excluding the driver’s locator and transport overhead.
        const button = page.getByRole('button', { name: 'Accept order' });
        const latency = await button.evaluate(
            (element, order) =>
                new Promise<number>((resolve, reject) => {
                    const observer = new MutationObserver(() => {
                        if (
                            !document.body.textContent?.includes(`Receipt accepted · order ${order}`) ||
                            ![...document.querySelectorAll('.list strong')].some(
                                (receipt) => receipt.textContent === `Order ${order}`,
                            )
                        )
                            return;
                        observer.disconnect();
                        clearTimeout(timer);
                        resolve(performance.now() - start);
                    });
                    const timer = setTimeout(() => {
                        observer.disconnect();
                        reject(new Error(`Order ${order} did not reach the receipt UI.`));
                    }, 2000);
                    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
                    const start = performance.now();
                    (element as HTMLButtonElement).click();
                }),
            order,
        );
        if (order > 5) timings.push(latency);
    }
    await expect(page.getByText('105 pending receipts', { exact: true })).toBeVisible();
    const sorted = timings.toSorted((a, b) => a - b);
    console.log(
        JSON.stringify({
            benchmark: 'five-line offline checkout',
            chromium: browser.version(),
            samples: sorted.length,
            p50Ms: sorted[49],
            p95Ms: sorted[94],
            p99Ms: sorted[98],
            failures: 0,
        }),
    );
});
