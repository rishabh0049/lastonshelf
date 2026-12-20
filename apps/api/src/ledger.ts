import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Cursor, LedgerEvent, RecentLedgerCursor, RecentLedgerPage } from '@lastonshelf/protocol';
import { first, rows } from './database.ts';
import type { Queryable } from './database.ts';
import { RequestError, missing } from './errors.ts';

export type OperationResult = { status: number; body: Record<string, unknown> };
type OperationScope = { storeId: string; authorId: string; kind: string; id: string };
export const managerOperationLimit = 2048;
export const terminalRejectionLimit = 64;

export function digest(value: string): string {
    return createHash('sha256').update(value).digest('hex');
}

export async function lockStore(tx: Queryable, storeId: string): Promise<void> {
    const store = await first(
        tx,
        sql`SELECT id FROM stores WHERE id = ${storeId} AND expires_at > clock_timestamp() FOR UPDATE`,
    );
    if (!store) throw missing();
}

export async function append(tx: Queryable, storeId: string, kind: string, payload: object) {
    const revision = await first<{ revision: string }>(
        tx,
        sql`
            UPDATE stores SET revision = revision + 1 WHERE id = ${storeId} RETURNING revision::text AS revision
        `,
    );
    if (!revision) throw new Error('Event store revision is missing.');
    const eventId = randomUUID();
    await tx.execute(sql`
        INSERT INTO ledger_events (store_id, revision, event_id, kind, payload)
        VALUES (${storeId}, ${revision.revision}, ${eventId}, ${kind}, ${JSON.stringify(payload)}::jsonb)
    `);
    return { eventId, revision: revision.revision };
}

export async function idempotent(
    tx: Queryable,
    scope: OperationScope,
    payload: object,
    run: () => Promise<OperationResult>,
) {
    const { storeId, authorId, kind, id } = scope;
    const canonical = JSON.stringify({ version: 1, kind, payload });
    const hash = digest(canonical);
    const previous = await first<{ canonical: string; hash: string; status: number; body: Record<string, unknown> }>(
        tx,
        sql`
            SELECT canonical_payload AS canonical, payload_digest AS hash, response_status AS status, response_body AS body
            FROM operations WHERE store_id = ${storeId} AND author_scope = ${authorId} AND command_kind = ${kind} AND operation_id = ${id}
        `,
    );
    if (previous) {
        if (previous.hash !== hash || previous.canonical !== canonical) {
            throw new RequestError(409, 'operation_conflict', 'This operation ID already belongs to another request.');
        }
        return { status: previous.status, body: previous.body };
    }
    // All callers hold the store row lock. Bound retained command history without deleting any idempotency
    // result, including failures. Successful sales are already bounded by immutable opening stock.
    const limit = kind === 'sale' ? terminalRejectionLimit : managerOperationLimit;
    const used = await first(tx, sql`
        SELECT 1 AS full FROM operations
        WHERE store_id = ${storeId} AND author_scope = ${authorId}
        ${kind === 'sale' ? sql`AND command_kind = 'sale' AND response_status >= 400` : sql``}
        LIMIT 1 OFFSET ${limit - 1}
    `);
    if (used) {
        if (kind === 'sale')
            throw new RequestError(409, 'terminal_reconciliation_limit', 'This terminal reached its reconciliation limit. Review its receipts with the manager.');
        throw new RequestError(409, 'workspace_operation_limit', 'This synthetic workspace reached its manager operation limit.');
    }
    const result = await run();
    await tx.execute(sql`
        INSERT INTO operations (store_id, author_scope, command_kind, operation_id, canonical_payload, payload_digest, response_status, response_body)
        VALUES (${storeId}, ${authorId}, ${kind}, ${id}, ${canonical}, ${hash}, ${result.status}, ${JSON.stringify(result.body)}::jsonb)
    `);
    return result;
}

export function problem(status: number, code: string, message: string, detail: object = {}): OperationResult {
    return { status, body: { code, message, retryable: false, ...detail } };
}

export function pageRange(cursor: Cursor, current: string) {
    const through = cursor.through ?? current;
    if (BigInt(cursor.after) > BigInt(through) || BigInt(through) > BigInt(current)) {
        throw new RequestError(400, 'invalid_cursor', 'The checkpoint is outside the current ledger range.');
    }
    return { after: cursor.after, through, limit: cursor.limit ?? 100 };
}

export function finishPage<T extends { revision: string }>(results: T[], limit: number, through: string) {
    const hasMore = results.length > limit;
    const items = results.slice(0, limit);
    return { items, through, nextAfter: hasMore ? items[items.length - 1].revision : through, hasMore };
}

export async function getRevision(tx: Queryable, storeId: string): Promise<string> {
    const store = await first<{ revision: string }>(
        tx,
        sql`SELECT revision::text AS revision FROM stores WHERE id = ${storeId}`,
    );
    if (!store) throw missing();
    return store.revision;
}

export async function ledgerPage(tx: Queryable, storeId: string, cursor: Cursor) {
    const range = pageRange(cursor, await getRevision(tx, storeId));
    const result = await rows<LedgerEvent>(
        tx,
        sql`
            SELECT revision::text AS revision, event_id AS "eventId", kind, recorded_at AS "recordedAt", payload
            FROM ledger_events WHERE store_id = ${storeId} AND revision > ${range.after} AND revision <= ${range.through}
            ORDER BY ledger_events.revision LIMIT ${range.limit + 1}
        `,
    );
    const { items, ...page } = finishPage(result, range.limit, range.through);
    return { ...page, events: items.map((row) => ({ ...row, recordedAt: new Date(row.recordedAt).toISOString() })) };
}

export async function recentLedgerPage(
    tx: Queryable,
    storeId: string,
    current: string,
    cursor: RecentLedgerCursor,
): Promise<RecentLedgerPage> {
    const { before, through = current, limit = 100 } = cursor;
    if (BigInt(through) > BigInt(current) || (before !== undefined && BigInt(before) > BigInt(through))) {
        throw new RequestError(400, 'invalid_cursor', 'The checkpoint is outside the current ledger range.');
    }
    const result = await rows<LedgerEvent>(
        tx,
        sql`
            SELECT revision::text AS revision, event_id AS "eventId", kind, recorded_at AS "recordedAt", payload
            FROM ledger_events WHERE store_id = ${storeId} AND revision <= ${through}
            ${before === undefined ? sql`` : sql`AND revision < ${before}`}
            ORDER BY ledger_events.revision DESC LIMIT ${limit + 1}
        `,
    );
    const events = result
        .slice(0, limit)
        .map((row) => ({ ...row, recordedAt: new Date(row.recordedAt).toISOString() }));
    return { events, through, nextBefore: result.length > limit ? events.at(-1)!.revision : null };
}
