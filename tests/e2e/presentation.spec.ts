import { join } from 'node:path';
import { expect, test } from '@playwright/test';

test('shows honest loading feedback and an interactive allocation preview', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    let releaseWorkspace!: () => void;
    const workspaceGate = new Promise<void>((resolve) => {
        releaseWorkspace = resolve;
    });
    await page.route('**/api/v1/demo/workspace', async (route) => {
        await workspaceGate;
        await route.continue();
    });
    try {
        await page.goto('/');
        const skeleton = page.getByRole('status', { name: 'Loading inventory…' });
        await expect(skeleton).toBeVisible();
        await expect(skeleton.locator('.skeleton').first()).toHaveCSS('animation-name', 'none');
        if (process.env.SHOWCASE_DIR)
            await page.screenshot({ path: join(process.env.SHOWCASE_DIR, 'loading-desktop.png') });
    } finally {
        releaseWorkspace();
    }
    const preview = page.getByRole('group', { name: 'Preview the unit allocation' });
    const counterB = preview.getByRole('button', { name: /Counter B/ });
    await counterB.focus();
    await counterB.press('Enter');
    await expect(counterB).toHaveAttribute('aria-pressed', 'true');
    await expect(preview.getByRole('button', { name: /Counter A/ })).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText('Counter B can sell the last unit while offline.')).toBeVisible();
    if (process.env.SHOWCASE_DIR) await page.screenshot({ path: join(process.env.SHOWCASE_DIR, 'welcome.png') });

    let releaseCreate!: () => void;
    const createGate = new Promise<void>((resolve) => {
        releaseCreate = resolve;
    });
    await page.route('**/api/v1/demo/workspaces', async (route) => {
        await createGate;
        await route.continue();
    });
    const create = page.getByRole('button', { name: 'Start single-unit demo' });
    try {
        await create.click();
        await expect(create).toHaveAttribute('aria-busy', 'true');
        await expect(create).toBeDisabled();
        await expect(create.locator('.spinner')).toBeVisible();
    } finally {
        releaseCreate();
    }
    await expect(page.getByRole('heading', { name: 'Store inventory' })).toBeVisible();
    await page.waitForFunction(async () => {
        const names = await caches.keys();
        const shellName = names.find((name) => name.startsWith('lastonshelf-shell-'));
        if (!shellName) return false;
        const assets = await (await caches.open(shellName)).keys();
        return assets.some(({ url }) => url.endsWith('.woff2'));
    });
});

test('all workspaces fit narrow screens and retain usable controls', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Start retail workspace' }).click();
    await expect(page.getByRole('heading', { name: 'Store inventory' })).toBeVisible();
    const checkWidth = async () => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    };
    await checkWidth();
    const stockRow = page.getByRole('row', { name: /Trail Bottle/ });
    await expect(stockRow).toBeVisible();
    await expect(stockRow.getByText('Outstanding', { exact: true })).toBeVisible();
    await expect(stockRow.getByText('Posted', { exact: true })).toBeVisible();
    const forecastItem = page.getByLabel('Forecast item');
    await forecastItem.selectOption({ label: 'Field Notebook' });
    const grantItem = page.getByRole('combobox', { name: 'Item', exact: true });
    await expect(grantItem).toHaveValue(await forecastItem.inputValue());
    await page.getByLabel('Investigation item').selectOption({ label: 'Travel Mug' });
    await expect(page.getByText('Local evidence mode')).toBeVisible();
    await expect(page.getByText('Live GPT questions need a local copy of this repository and a server-side API key.')).toBeVisible();
    await page.getByRole('button', { name: 'Investigate' }).click();
    await expect(page.locator('#investigation .inner-result')).toContainText('Travel Mug');
    await expect(page.locator('#investigation .inner-result')).toContainText('Verified facts');
    await expect(grantItem).toHaveValue(await forecastItem.inputValue());
    await page.getByRole('navigation', { name: 'Inventory sections' }).getByRole('link', { name: 'Counters' }).click();
    await page.getByLabel('Counter name').fill('Mobile layout counter');
    await page.getByRole('button', { name: 'Create invite' }).click();
    await expect(page.getByLabel('Invite code')).toHaveValue(/^[A-Za-z0-9_-]{43}$/);
    const code = await page.getByLabel('Invite code').inputValue();
    if (process.env.SHOWCASE_DIR)
        await page.screenshot({ path: join(process.env.SHOWCASE_DIR, 'mobile-inventory.png'), fullPage: true });

    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Counter' }).click();
    await page.getByLabel('Invite code').fill(code);
    await page.getByRole('button', { name: 'Enroll counter' }).click();
    await expect(page.getByRole('heading', { name: 'Mobile layout counter' })).toBeVisible();
    await checkWidth();
    const addItem = page.getByRole('button', { name: 'Add Trail Bottle' });
    const bounds = await addItem.boundingBox();
    expect(bounds?.width).toBeGreaterThanOrEqual(44);
    expect(bounds?.height).toBeGreaterThanOrEqual(44);
    await addItem.click();
    await expect(page.getByRole('link', { name: /Review basket/ })).toBeVisible();
    await page.getByRole('link', { name: /Review basket/ }).click();
    await expect(page.getByRole('button', { name: 'Accept order' })).toBeEnabled();
    if (process.env.SHOWCASE_DIR)
        await page.screenshot({ path: join(process.env.SHOWCASE_DIR, 'mobile-counter.png'), fullPage: true });
    await page.setViewportSize({ width: 320, height: 740 });
    await checkWidth();

    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Replay lab' }).click();
    await expect(page.getByRole('heading', { name: 'Replay lab' })).toBeVisible();
    await checkWidth();
    await page.getByLabel('Scenario').selectOption('shift');
    await page.getByRole('button', { name: 'Run replay' }).click();
    await expect(page.getByRole('heading', { name: 'Allocation results' })).toBeVisible();
    await checkWidth();
    const resultsTable = page.getByRole('region', { name: 'Allocation results table' });
    await resultsTable.focus();
    await expect(resultsTable).toBeFocused();
    await page.getByRole('slider', { name: 'Held-out window' }).press('End');
    await expect(page.getByText('Window 36 ·', { exact: false })).toBeVisible();
});
