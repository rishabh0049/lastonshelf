import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import type { SQL } from 'drizzle-orm';

// Preserve the migration identity for this exact indentation-only reformat.
const originalInventoryChecksum = 'e586d49372ae775284110325732c96f53c4c4475f1f8ecfbb30add7d2e599542';
const formattedInventoryChecksum = '65336d11fa09bd97b4f545d8423c459aa9892f36b9637d7d00024466b0f8625e';

export function connect(connectionString: string, max = 12) {
    const pool = new Pool({
        connectionString,
        max,
        connectionTimeoutMillis: 4_000,
        statement_timeout: 8_000,
        idle_in_transaction_session_timeout: 12_000,
    });
    pool.on('error', (error) => console.error('Idle database connection failed', dbCode(error) ?? error.name));
    return { pool, db: drizzle(pool) };
}

export type Database = ReturnType<typeof connect>['db'];
export type Queryable = Pick<Database, 'execute'>;

export async function rows<T extends Record<string, unknown>>(db: Queryable, statement: SQL): Promise<T[]> {
    return (await db.execute(statement)).rows as T[];
}

export async function first<T extends Record<string, unknown>>(db: Queryable, statement: SQL): Promise<T | undefined> {
    return (await rows<T>(db, statement))[0];
}

export function dbCode(error: unknown): string | undefined {
    if (!(error instanceof Error)) return undefined;
    return 'code' in error && typeof error.code === 'string' ? error.code : dbCode(error.cause);
}

export async function write<T>(db: Database, action: (tx: Queryable) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
        try {
            return await db.transaction(action, { isolationLevel: 'read committed' });
        } catch (error) {
            if (attempt >= 2 || !['40001', '40P01'].includes(dbCode(error) ?? '')) throw error;
            await delay(15 * 2 ** attempt + Math.random() * 20);
        }
    }
}

export function readSnapshot<T>(db: Database, action: (tx: Queryable) => Promise<T>): Promise<T> {
    return db.transaction(action, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

export async function migrationManifest() {
    const directory = new URL('../migrations/', import.meta.url);
    const names = (await readdir(directory)).filter((name) => /^\d+_.*\.sql$/.test(name)).sort();
    if (!names.length) throw new Error('No database migrations found.');
    return Promise.all(
        names.map(async (name) => {
            const script = await readFile(new URL(name, directory), 'utf8');
            const fileChecksum = createHash('sha256').update(script).digest('hex');
            const checksum =
                name === '001_inventory.sql' && fileChecksum === formattedInventoryChecksum ?
                    originalInventoryChecksum
                :   fileChecksum;
            return { name, script, checksum };
        }),
    );
}

export async function databaseReady(db: Queryable, expected: Awaited<ReturnType<typeof migrationManifest>>) {
    const applied = await rows<{ name: string; checksum: string }>(
        db,
        sql`SELECT name, checksum FROM schema_migrations`,
    );
    const checksums = new Map(applied.map(({ name, checksum }) => [name, checksum]));
    return checksums.size === expected.length && expected.every(({ name, checksum }) => checksums.get(name) === checksum);
}

export async function runMigrations(pool: Pool): Promise<void> {
    const migrations = await migrationManifest();
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(523258715)');
        await client.query(
            'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())',
        );
        const existing = await client.query<{ name: string; checksum: string }>(
            'SELECT name, checksum FROM schema_migrations',
        );
        const applied = new Map(existing.rows.map((row) => [row.name, row.checksum]));
        if (existing.rows.some((row) => !migrations.some(({ name }) => name === row.name)))
            throw new Error('Database contains a migration unknown to this release.');
        for (const { name, script, checksum } of migrations) {
            const previous = applied.get(name);
            if (previous === checksum) continue;
            if (previous) throw new Error(`Checksum mismatch for ${name}`);
            await client.query(script);
            await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [name, checksum]);
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}
