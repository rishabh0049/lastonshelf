import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { createApp } from './app.ts';
import { connect } from './database.ts';
import { modelInvestigator } from './investigation.ts';

const { DATABASE_URL, APP_SECRET, APP_ORIGIN, HOST = '127.0.0.1', PORT = '3000' } = process.env;
if (!DATABASE_URL || !APP_SECRET) throw new Error('Set DATABASE_URL and APP_SECRET in the environment or .env.');
const { db, pool } = connect(DATABASE_URL);
const app = await createApp({
    db,
    origin: APP_ORIGIN ?? process.env.RENDER_EXTERNAL_URL ?? `http://localhost:${PORT}`,
    secret: APP_SECRET,
    staticRoot: fileURLToPath(new URL('../../web/out/', import.meta.url)),
    logger: true,
    trustRenderEdge: process.env.LASTONSHELF_PUBLIC_DEMO === '1' && Boolean(process.env.RENDER_EXTERNAL_URL),
    investigationModel: modelInvestigator(process.env),
});

// Purge only complete synthetic workspaces after a one-day grace period. Each run is bounded.
const cleanup = setInterval(
    async () => {
        try {
            await db.execute(
                sql`DELETE FROM sessions WHERE digest IN (SELECT digest FROM sessions WHERE expires_at < now() LIMIT 1000)`,
            );
            await db.execute(
                sql`DELETE FROM stores WHERE id IN (SELECT id FROM stores WHERE expires_at < now() - interval '1 day' LIMIT 20 FOR UPDATE SKIP LOCKED)`,
            );
        } catch {
            app.log.warn('Synthetic workspace cleanup will be retried.');
        }
    },
    15 * 60 * 1000,
);
cleanup.unref();

app.addHook('onClose', async () => {
    clearInterval(cleanup);
    await pool.end();
});
for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => {
        void app.close();
    });
try {
    await app.listen({ host: HOST, port: Number(PORT) });
} catch (error) {
    await app.close();
    throw error;
}
