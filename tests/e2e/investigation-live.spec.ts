import { expect, test } from '@playwright/test';
import type { InvestigationResponse } from '@lastonshelf/protocol';

test('live GPT cites the grant and sees the sale only after reconnect', async ({ browser, page, baseURL }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Start single-unit demo' }).click();
    await expect(page.getByRole('heading', { name: 'Store inventory' })).toBeVisible();
    const section = page.locator('#investigation');
    await expect(section.getByText('Model configured')).toBeVisible();
    const answer = async (question: string, expected: RegExp) => {
        await section.getByLabel('Question').fill(question);
        const [response] = await Promise.all([
            page.waitForResponse((response) => response.url().endsWith('/investigations')),
            section.getByRole('button', { name: 'Investigate', exact: true }).click(),
        ]);
        expect(response.status()).toBe(200);
        const result: InvestigationResponse = await response.json();
        expect(result).toMatchObject({ source: 'model', answer: expect.stringMatching(expected) });
        await expect(section.getByText(/AI-assisted/)).toBeVisible();
        await expect(section.locator('.assistant-response')).toHaveText(expected);
    };
    const posted = 'How many Trail Bottle units have posted as confirmed sales?';
    await answer(posted, /0 units posted as confirmed sales/);

    await page.getByLabel('Counter name').fill('Counter A');
    await page.getByRole('button', { name: 'Create invite' }).click();
    const invite = page.getByLabel('Invite code');
    await expect(invite).toHaveValue(/^[A-Za-z0-9_-]{43}$/);
    const context = await browser.newContext();
    try {
        const terminal = await context.newPage();
        await terminal.goto(`${baseURL}/terminal/`);
        await terminal.getByLabel('Invite code').fill(await invite.inputValue());
        await terminal.getByRole('button', { name: 'Enroll counter' }).click();
        await expect(terminal.getByRole('heading', { name: 'Counter A' })).toBeVisible();
        await terminal.waitForFunction(() => navigator.serviceWorker.controller !== null);
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await page.getByLabel('Active counter').selectOption({ label: 'Counter A' });
        await page.getByRole('button', { name: 'Grant rights' }).click();
        await expect(page.getByText('Selling rights allocated.')).toBeVisible();
        await terminal.getByRole('button', { name: 'Sync now' }).click();
        await expect(terminal.getByText('1 available here')).toBeVisible();

        await section.getByLabel('Counter scope').selectOption({ label: 'Counter A' });
        await answer('What did the recorded grant to Counter A reserve for Trail Bottle?', /A grant reserved 1 unit of Trail Bottle for Counter A/);
        await section.getByRole('button', { name: /^Event / }).click();
        await expect(page.getByRole('region', { name: 'Selected ledger event' })).toContainText('Selling rights allocated');

        await context.setOffline(true);
        await terminal.getByRole('button', { name: 'Add Trail Bottle' }).click();
        await terminal.getByRole('button', { name: 'Accept order' }).click();
        await expect(terminal.getByText('Pending sync', { exact: true })).toBeVisible();
        await terminal.reload();
        await expect(terminal.getByText('Pending sync', { exact: true })).toBeVisible();
        await context.setOffline(false);
        await expect(terminal.getByText('Confirmed', { exact: true })).toBeVisible({ timeout: 12_000 });
        await section.getByLabel('Counter scope').selectOption({ label: 'Entire store' });
        await answer(posted, /1 unit posted as confirmed sales/);
    } finally {
        await context.close();
    }
});
