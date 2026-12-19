import { connect, runMigrations } from './database.ts';

if (!process.env.APP_ORIGIN && process.env.RENDER_EXTERNAL_URL)
    process.env.APP_ORIGIN = process.env.RENDER_EXTERNAL_URL;

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('Set DATABASE_URL before starting LastOnShelf.');
const { pool } = connect(connectionString);
try {
    await runMigrations(pool);
    console.log('LastOnShelf database migrations are current.');
} finally {
    await pool.end();
}

await import('./main.ts');
