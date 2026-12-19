import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 3110);
const liveAI = process.env.LIVE_AI_BROWSER === '1';
const browserBenchmark = process.env.BENCHMARK_BROWSER === '1';
const hostedOrigin = process.env.E2E_BASE_URL;
export const testOrigin = `http://127.0.0.1:${port}`;

export default defineConfig({
    testDir: './tests/e2e',
    outputDir: `test-results/${hostedOrigin ? 'hosted' : liveAI ? 'live-ai' : browserBenchmark ? 'benchmark' : 'browser'}`,
    testIgnore: [
        ...(browserBenchmark ? [] : ['**/checkout-benchmark.spec.ts']),
        ...(liveAI ? [] : ['**/investigation-live.spec.ts']),
    ],
    timeout: hostedOrigin ? 120_000 : 60_000,
    workers: 1,
    retries: 0,
    reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
    use: { ...devices['Desktop Chrome'], baseURL: hostedOrigin ?? testOrigin, trace: 'retain-on-failure' },
    webServer: hostedOrigin ? undefined : {
        command: `node apps/api/src/migrate.ts && node ${liveAI ? '--env-file-if-exists=.env ' : ''}apps/api/src/main.ts`,
        url: `${testOrigin}/readyz`,
        reuseExistingServer: false,
        timeout: 30_000,
        env: {
            APP_ORIGIN: testOrigin,
            PORT: `${port}`,
            HOST: '127.0.0.1',
            NODE_ENV: 'production',
            DATABASE_URL: process.env.TEST_DATABASE_URL ?? '',
            APP_SECRET: 'fixture-only-playwright-application-secret-2026',
            ...(liveAI ? {} : { GROQ_API_KEY: '', OPENAI_API_KEY: '' }),
        },
    },
});
