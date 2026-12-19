import { connect, runMigrations } from './database.ts';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('Set DATABASE_URL before running migrations.');
const { pool } = connect(connectionString);
try {
    await runMigrations(pool);
    console.log('LastOnShelf database migrations are current.');
} finally {
    await pool.end();
}
