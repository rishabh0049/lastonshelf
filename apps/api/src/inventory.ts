import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { debitBasket, DomainError } from '@lastonshelf/domain';
import { canonicalSale } from '@lastonshelf/protocol';
import type { AllocationApproval, Cursor, Enrollment, Grant, GrantCommand, Inventory, Sale } from '@lastonshelf/protocol';
import { first, readSnapshot, rows, write } from './database.ts';
import type { Database, Queryable } from './database.ts';
import { enrollment, manager, terminal } from './enrollment.ts';
import type { Credentials } from './enrollment.ts';
import { append, digest, finishPage, getRevision, idempotent, lockStore, pageRange, problem } from './ledger.ts';
import { RequestError } from './errors.ts';

async function reserveGrant(tx: Queryable, storeId: string, enrollmentId: string, skuId: string, quantity: number) {
    const changed = await tx.execute(sql`
        UPDATE stock SET unallocated = unallocated - ${quantity}
        WHERE store_id = ${storeId} AND sku_id = ${skuId} AND unallocated >= ${quantity}
    `);
    if (changed.rowCount !== 1) throw new Error('Free stock changed under the store lock.');
    await tx.execute(sql`
        INSERT INTO terminal_budgets (store_id, enrollment_id, sku_id, outstanding)
        VALUES (${storeId}, ${enrollmentId}, ${skuId}, ${quantity})
        ON CONFLICT (store_id, enrollment_id, sku_id) DO UPDATE SET outstanding = terminal_budgets.outstanding + EXCLUDED.outstanding
    `);
    const grantId = randomUUID();
    const { revision } = await append(tx, storeId, 'grant', { grantId, enrollmentId, skuId, quantity });
    await tx.execute(sql`
        INSERT INTO grants (store_id, grant_id, enrollment_id, sku_id, quantity, revision)
        VALUES (${storeId}, ${grantId}, ${enrollmentId}, ${skuId}, ${quantity}, ${revision})
    `);
    return { grantId, revision };
}

export async function grantRights(db: Database, raw: string | undefined, storeId: string, command: GrantCommand) {
    return write(db, async (tx) => {
        await lockStore(tx, storeId);
        await manager(tx, raw, storeId);
        const { operationId, enrollmentId, skuId, quantity } = command;
        return idempotent(
            tx,
            { storeId, authorId: storeId, kind: 'grant', id: operationId },
            { enrollmentId, skuId, quantity },
            async () => {
                const target = await enrollment(tx, storeId, enrollmentId);
                if (!target) return problem(404, 'scope_not_found', 'The counter is outside this workspace.');
                if (target.status !== 'active')
                    return problem(409, 'enrollment_inactive', 'Allocate to an active counter.');
                const item = await first<{ unallocated: number }>(
                    tx,
                    sql`SELECT unallocated FROM stock WHERE store_id = ${storeId} AND sku_id = ${skuId}`,
                );
                if (!item) return problem(404, 'scope_not_found', 'The item is outside this workspace.');
                if (item.unallocated < quantity)
                    return problem(
                        409,
                        'insufficient_free_stock',
                        `Only ${item.unallocated} unallocated units are available.`,
                    );
                return { status: 201, body: await reserveGrant(tx, storeId, enrollmentId, skuId, quantity) };
            },
        );
    });
}

export async function approveAllocation(db: Database, raw: string | undefined, storeId: string, input: AllocationApproval) {
    const { skuId, asOfRevision, operationId } = input;
    const grants = [...input.grants].sort((a, b) => a.enrollmentId.localeCompare(b.enrollmentId));
    const total = grants.reduce((sum, grant) => sum + grant.quantity, 0);
    return write(db, async (tx) => {
        await lockStore(tx, storeId);
        await manager(tx, raw, storeId);
        return idempotent(tx, { storeId, authorId: storeId, kind: 'allocation', id: operationId }, { skuId, asOfRevision, grants }, async () => {
            if (await getRevision(tx, storeId) !== asOfRevision)
                return problem(409, 'stale_allocation', 'Inventory changed. Refresh the forecast before approving it.');
            const item = await first<{ unallocated: number }>(tx, sql`SELECT unallocated FROM stock WHERE store_id = ${storeId} AND sku_id = ${skuId}`);
            if (!item) return problem(404, 'scope_not_found', 'The item is outside this workspace.');
            if (total > item.unallocated) return problem(409, 'insufficient_free_stock', `Only ${item.unallocated} unallocated units are available.`);
            for (const { enrollmentId } of grants) {
                const target = await enrollment(tx, storeId, enrollmentId);
                if (!target) return problem(404, 'scope_not_found', 'A counter is outside this workspace.');
                if (target.status !== 'active') return problem(409, 'enrollment_inactive', 'All recipients must be active counters.');
            }
            const applied: { grantId: string; revision: string; enrollmentId: string; quantity: number }[] = [];
            for (const grant of grants) {
                const result = await reserveGrant(tx, storeId, grant.enrollmentId, skuId, grant.quantity);
                applied.push({ ...result, ...grant });
            }
            return { status: 201, body: { grants: applied, total, revision: applied[applied.length - 1].revision } };
        });
    });
}

export async function postSale(db: Database, credentials: Credentials, input: Sale) {
    const { storeId } = await terminal(db, credentials);
    const sale = canonicalSale(input);
    return write(db, async (tx) => {
        await lockStore(tx, storeId);
        const current = await terminal(tx, credentials);
        const enrollmentId = current.enrollment.id;
        return idempotent(
            tx,
            { storeId, authorId: enrollmentId, kind: 'sale', id: sale.operationId },
            sale,
            async () => {
                const reject = async (code: string, message: string) => {
                    const { eventId, revision } = await append(tx, storeId, 'reconciliation', {
                        enrollmentId,
                        code,
                        operationId: sale.operationId,
                        deviceSeq: sale.deviceSeq,
                    });
                    return problem(409, code, message, { eventId, revision });
                };
                const sequenceUsed = await first(
                    tx,
                    sql`
                        SELECT operation_id FROM sales
                        WHERE store_id = ${storeId} AND enrollment_id = ${enrollmentId} AND device_seq = ${sale.deviceSeq}
                    `,
                );
                if (sequenceUsed)
                    return reject('sequence_conflict', 'Another posted sale already uses this terminal sequence.');
                const budgets = await rows<{ skuId: string; outstanding: number }>(
                    tx,
                    sql`
                        SELECT sku_id AS "skuId", outstanding FROM terminal_budgets WHERE store_id = ${storeId} AND enrollment_id = ${enrollmentId}
                    `,
                );
                try {
                    debitBasket(new Map(budgets.map((row) => [row.skuId, row.outstanding])), sale.lines);
                } catch (error) {
                    if (!(error instanceof DomainError) || error.code !== 'insufficient_rights') throw error;
                    return reject(
                        'budget_mismatch',
                        'The cloud budget cannot cover this receipt. Review it with the manager.',
                    );
                }
                const { revision, eventId } = await append(tx, storeId, 'sale', { ...sale, enrollmentId });
                await tx.execute(sql`
                    INSERT INTO sales (store_id, enrollment_id, operation_id, device_seq, occurred_at, request_digest, revision)
                    VALUES (${storeId}, ${enrollmentId}, ${sale.operationId}, ${sale.deviceSeq}, ${sale.occurredAt}, ${digest(JSON.stringify(sale))}, ${revision})
                `);
                for (const { skuId, quantity } of sale.lines) {
                    const debit =
                        await tx.execute(sql`
                            UPDATE terminal_budgets SET outstanding = outstanding - ${quantity}
                            WHERE store_id = ${storeId} AND enrollment_id = ${enrollmentId} AND sku_id = ${skuId} AND outstanding >= ${quantity}
                        `);
                    const stock = await tx.execute(
                        sql`UPDATE stock SET posted = posted + ${quantity} WHERE store_id = ${storeId} AND sku_id = ${skuId}`,
                    );
                    if (debit.rowCount !== 1 || stock.rowCount !== 1)
                        throw new Error('A validated sale could not move its budget.');
                    await tx.execute(sql`
                        INSERT INTO sale_lines (store_id, enrollment_id, operation_id, sku_id, quantity)
                        VALUES (${storeId}, ${enrollmentId}, ${sale.operationId}, ${skuId}, ${quantity})
                    `);
                }
                return {
                    status: 200,
                    body: { operationId: sale.operationId, enrollmentId, status: 'posted', eventId, revision },
                };
            },
        );
    });
}

export async function pullChanges(db: Database, credentials: Credentials, cursor: Cursor) {
    return readSnapshot(db, async (tx) => {
        const { storeId, enrollment: device } = await terminal(tx, credentials);
        const { after, through, limit } = pageRange(cursor, await getRevision(tx, storeId));
        const result = await rows<Grant>(
            tx,
            sql`
                SELECT grant_id AS "grantId", enrollment_id AS "enrollmentId", sku_id AS "skuId", quantity, revision::text AS revision
                FROM grants WHERE store_id = ${storeId} AND enrollment_id = ${device.id} AND revision > ${after} AND revision <= ${through}
                ORDER BY grants.revision LIMIT ${limit + 1}
            `,
        );
        const { items, ...page } = finishPage(result, limit, through);
        return {
            ...page,
            grants: items,
            enrollmentId: device.id,
            state: device.status,
            lifecycleRevision: device.lifecycleRevision,
        };
    });
}

export async function confirmContact(db: Database, credentials: Credentials, appliedThrough: string) {
    const { storeId } = await terminal(db, credentials);
    await write(db, async (tx) => {
        await lockStore(tx, storeId);
        const current = await terminal(tx, credentials);
        if (BigInt(appliedThrough) > BigInt(await getRevision(tx, storeId)))
            throw new RequestError(400, 'invalid_cursor', 'The checkpoint is ahead of the server.');
        await tx.execute(sql`
            UPDATE enrollments SET last_sync_at = clock_timestamp()
            WHERE store_id = ${storeId} AND id = ${current.enrollment.id}
            AND (last_sync_at IS NULL OR last_sync_at < clock_timestamp() - interval '10 seconds')
        `);
    });
}

export async function inventory(tx: Queryable, storeId: string): Promise<Inventory> {
    const revision = await getRevision(tx, storeId);
    const stock = await rows<Inventory['stock'][number]>(
        tx,
        sql`
            SELECT s.sku_id AS "skuId", s.code, s.label, s.opening, s.unallocated, s.posted,
                COALESCE(b.units, 0)::integer AS outstanding FROM stock s
            LEFT JOIN (SELECT sku_id, sum(outstanding) AS units FROM terminal_budgets WHERE store_id = ${storeId} GROUP BY sku_id) b
                ON b.sku_id = s.sku_id WHERE s.store_id = ${storeId} ORDER BY s.code
        `,
    );
    const devices = await rows<Enrollment>(
        tx,
        sql`
            SELECT id, label, status, lifecycle_revision::text AS "lifecycleRevision", last_sync_at AS "lastSyncAt"
            FROM enrollments WHERE store_id = ${storeId} ORDER BY label, id
        `,
    );
    const budgets = await rows<Inventory['budgets'][number]>(
        tx,
        sql`
            SELECT enrollment_id AS "enrollmentId", sku_id AS "skuId", outstanding FROM terminal_budgets
            WHERE store_id = ${storeId} ORDER BY enrollment_id, sku_id
        `,
    );
    return {
        storeId,
        revision,
        stock,
        budgets,
        enrollments: devices.map((row) => ({
            ...row,
            lastSyncAt: row.lastSyncAt ? new Date(row.lastSyncAt).toISOString() : null,
        })),
    };
}

export async function stockAtRevision(db: Database, raw: string | undefined, storeId: string, at: string) {
    return readSnapshot(db, async (tx) => {
        await manager(tx, raw, storeId);
        if (BigInt(at) > BigInt(await getRevision(tx, storeId)))
            throw new RequestError(400, 'invalid_cursor', 'This revision has not been recorded.');
        const stock = await rows<Inventory['stock'][number]>(
            tx,
            sql`
                WITH issued AS (
                    SELECT sku_id, sum(quantity) AS units FROM grants WHERE store_id = ${storeId} AND revision <= ${at} GROUP BY sku_id
                ), posted AS (
                    SELECT l.sku_id, sum(l.quantity) AS units FROM sale_lines l JOIN sales s USING (store_id, enrollment_id, operation_id)
                    WHERE l.store_id = ${storeId} AND s.revision <= ${at} GROUP BY l.sku_id
                ) SELECT i.sku_id AS "skuId", i.code, i.label, i.opening,
                    (i.opening - COALESCE(g.units,0))::integer AS unallocated,
                    (COALESCE(g.units,0) - COALESCE(p.units,0))::integer AS outstanding,
                    COALESCE(p.units,0)::integer AS posted FROM stock i
                    LEFT JOIN issued g USING (sku_id) LEFT JOIN posted p USING (sku_id)
                    WHERE i.store_id = ${storeId} AND ${at}::bigint > 0 ORDER BY i.code
            `,
        );
        return { asOfRevision: at, stock };
    });
}
