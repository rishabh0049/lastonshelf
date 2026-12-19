import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { modelInvestigator } from '../apps/api/src/investigation.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const env: NodeJS.ProcessEnv = { ...process.env, APP_SECRET: process.env.APP_SECRET || randomBytes(32).toString('hex') };

if (process.argv.includes('--ai')) {
    const model = modelInvestigator(env);
    if (!model) throw new Error('Set GROQ_API_KEY for GPT-OSS on Groq, or configure OpenAI. See .env.example.');
    console.log(`GPT configured: ${model.model} via ${model.provider}. Run corepack pnpm test:ai to verify provider access.`);
} else {
    // The basic judge demo should not contact either provider.
    env.GROQ_API_KEY = '';
    env.OPENAI_API_KEY = '';
}

try {
    await access(join(root, 'apps/web/out/web-assets.json'));
} catch {
    throw new Error('Build the offline shell first: corepack pnpm build.');
}

const application = spawn(process.execPath, [
    'scripts/with-postgres.ts', process.execPath,
    '--import', './apps/api/src/migrate.ts', 'apps/api/src/main.ts',
], { cwd: root, env, stdio: 'inherit' });
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
        stopping = true;
        application.kill(signal);
    });
}
process.exitCode = await new Promise<number>((resolve, reject) => {
    application.once('error', reject);
    application.once('exit', (code) => resolve(code ?? (stopping ? 0 : 1)));
});
