import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [program, ...args] = process.argv.slice(2);
if (!program) throw new Error('Usage: node scripts/with-postgres.ts <command> [args...]');

const configured = process.env.PGBIN ?? spawnSync('pg_config', ['--bindir'], { encoding: 'utf8' }).stdout?.trim();
if (!configured) throw new Error('Install PostgreSQL server binaries or set PGBIN.');
const root = await mkdtemp(join(tmpdir(), 'lastonshelf-test-'));
const data = join(root, 'data');
let running = false;

function pg(bin: string, parameters: string[]) {
    const result = spawnSync(join(configured!, bin), parameters, {
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C' },
    });
    if (result.error || result.status !== 0)
        throw new Error(result.error?.message ?? `${bin} failed: ${result.stderr}${result.stdout}`);
}

async function availablePort() {
    const listener = createServer();
    await new Promise<void>((resolve, reject) => {
        listener.once('error', reject);
        listener.listen(0, '127.0.0.1', resolve);
    });
    const address = listener.address();
    if (typeof address !== 'object' || !address) throw new Error('Failed to reserve a test port.');
    await new Promise<void>((resolve, reject) => listener.close((error) => (error ? reject(error) : resolve())));
    return address.port;
}

try {
    const password = randomBytes(24).toString('hex');
    const port = await availablePort();
    const secret = join(root, 'password');
    await writeFile(secret, `${password}\n`, { mode: 0o600 });
    pg('initdb', [
        '-D',
        data,
        '--no-locale',
        '-E',
        'UTF8',
        '-U',
        'lastonshelf',
        '--pwfile',
        secret,
        '-A',
        'scram-sha-256',
    ]);
    await rm(secret);
    pg('pg_ctl', [
        '-D',
        data,
        '-l',
        join(root, 'postgres.log'),
        '-o',
        `-h 127.0.0.1 -p ${port} -k ${root}`,
        '-w',
        'start',
    ]);
    running = true;
    const database = `postgresql://lastonshelf:${password}@127.0.0.1:${port}/postgres`;
    const child = spawn(program, args, {
        stdio: 'inherit',
        env: { ...process.env, DATABASE_URL: database, TEST_DATABASE_URL: database },
    });
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => child.kill(signal));
    process.exitCode = await new Promise<number>((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code) => resolve(code ?? 1));
    });
} finally {
    if (running) pg('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
    await rm(root, { force: true, recursive: true });
}
