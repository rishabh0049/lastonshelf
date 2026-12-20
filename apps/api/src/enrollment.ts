import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { protocolVersion } from '@lastonshelf/protocol';
import type { CatalogItem, Claim, Enrollment, Invite, Provisioned } from '@lastonshelf/protocol';
import { canChangeLifecycle } from '@lastonshelf/domain';
import { first, rows, write } from './database.ts';
import type { Database, Queryable } from './database.ts';
import { append, digest, idempotent, lockStore, problem } from './ledger.ts';
import { RequestError, missing, unauthorized } from './errors.ts';

type Session = {
    storeId: string | null;
    enrollmentId: string | null;
    installId: string | null;
    role: 'manager' | 'terminal';
};
type EnrollmentRow = Enrollment & { installId: string | null };
export type Credentials = { token: string | undefined; installId?: string };

export const lifetimeSeconds = 7 * 24 * 60 * 60;
const moment = sql`clock_timestamp()`;

export function token(): string {
    return randomBytes(32).toString('base64url');
}

export async function session(db: Queryable, raw: string | undefined, lock = false): Promise<Session> {
    if (!raw || !/^[a-zA-Z0-9_-]{43}$/.test(raw)) throw unauthorized();
    const stored = await first<Session>(
        db,
        sql`
            SELECT store_id AS "storeId", enrollment_id AS "enrollmentId", install_id AS "installId", role
            FROM sessions WHERE digest = ${digest(raw)} AND expires_at > ${moment} ${lock ? sql`FOR UPDATE` : sql``}
        `,
    );
    if (!stored) throw unauthorized();
    if (
        stored.storeId &&
        !(await first(db, sql`SELECT id FROM stores WHERE id = ${stored.storeId} AND expires_at > ${moment}`))
    ) {
        throw unauthorized();
    }
    return stored;
}

export async function manager(db: Queryable, raw: string | undefined, storeId?: string): Promise<string> {
    const current = await session(db, raw);
    if (current.role !== 'manager' || !current.storeId) throw unauthorized();
    if (storeId && current.storeId !== storeId) throw missing();
    return current.storeId;
}

export async function enrollment(db: Queryable, storeId: string, id: string) {
    return first<EnrollmentRow>(
        db,
        sql`
            SELECT id, label, status, install_id AS "installId", lifecycle_revision::text AS "lifecycleRevision"
            FROM enrollments WHERE store_id = ${storeId} AND id = ${id}
        `,
    );
}

export async function terminal(db: Queryable, credentials: Credentials) {
    const current = await session(db, credentials.token);
    if (
        current.role !== 'terminal' ||
        !current.storeId ||
        !current.enrollmentId ||
        !current.installId ||
        current.installId !== credentials.installId
    ) {
        throw unauthorized();
    }
    const active = await enrollment(db, current.storeId, current.enrollmentId);
    if (!active || active.status === 'invited' || active.installId !== current.installId) throw unauthorized();
    if (active.status === 'revoked')
        throw new RequestError(403, 'enrollment_revoked', 'This terminal has been revoked.');
    return { storeId: current.storeId, enrollment: active };
}

export async function catalog(db: Queryable, storeId: string) {
    return rows<CatalogItem>(
        db,
        sql`SELECT sku_id AS "skuId", code, label FROM stock WHERE store_id = ${storeId} ORDER BY code`,
    );
}

function encryptTicket(raw: string, key: Buffer): string {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    return Buffer.concat([nonce, cipher.update(raw, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString(
        'base64url',
    );
}

function decryptTicket(encoded: string, key: Buffer): string {
    const data = Buffer.from(encoded, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(-16));
    return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString('utf8');
}

const items = [
    { code: 'SKU-001', label: 'Trail Bottle', opening: 250 },
    { code: 'SKU-002', label: 'Canvas Tote', opening: 180 },
    { code: 'SKU-003', label: 'Field Notebook', opening: 320 },
    { code: 'SKU-004', label: 'Travel Mug', opening: 150 },
    { code: 'SKU-005', label: 'Desk Organizer', opening: 220 },
];

export async function createWorkspace(db: Database, scenario: 'last-unit' | 'retail', limit = 500) {
    const storeId = randomUUID();
    const raw = token();
    const stock = (scenario === 'last-unit' ? [{ ...items[0], opening: 1 }] : items).map((item) => ({
        skuId: randomUUID(),
        ...item,
    }));
    const result = await write(db, async (tx) => {
        // Serialize only admission, across API replicas, so simultaneous requests cannot exceed capacity.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(523258716)`);
        const capacity = await first<{ full: boolean }>(tx, sql`SELECT count(*) >= ${limit} AS full FROM stores`);
        if (capacity?.full)
            throw new RequestError(503, 'workspace_capacity', 'Demo workspace capacity reached. Please try later.');
        await tx.execute(sql`INSERT INTO stores (id, expires_at) VALUES (${storeId}, ${moment} + interval '7 days')`);
        for (const item of stock) {
            await tx.execute(sql`
                INSERT INTO stock (store_id, sku_id, code, label, opening, unallocated)
                VALUES (${storeId}, ${item.skuId}, ${item.code}, ${item.label}, ${item.opening}, ${item.opening})
            `);
        }
        await tx.execute(sql`
            INSERT INTO sessions (digest, role, store_id, expires_at)
            SELECT ${digest(raw)}, 'manager', id, expires_at FROM stores WHERE id = ${storeId}
        `);
        return append(tx, storeId, 'opening', { stock });
    });
    return { raw, storeId, ...result };
}

export async function openTerminalSession(db: Database, raw: string | undefined, installId?: string): Promise<string> {
    if (raw) {
        try {
            const current = await session(db, raw);
            if (current.role === 'terminal' && (!current.installId || !installId || current.installId === installId))
                return raw;
        } catch (error) {
            if (!(error instanceof RequestError) || error.code !== 'session_required') throw error;
        }
    }
    const newToken = token();
    await write(db, async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(523258717)`);
        const capacity = await first<{ full: boolean }>(
            tx,
            sql`SELECT count(*) >= 2000 AS full FROM sessions WHERE store_id IS NULL`,
        );
        if (capacity?.full)
            throw new RequestError(503, 'session_capacity', 'Terminal setup capacity reached. Please try later.');
        await tx.execute(sql`
            INSERT INTO sessions (digest, role, expires_at)
            VALUES (${digest(newToken)}, 'terminal', ${moment} + interval '30 minutes')
        `);
    });
    return newToken;
}

export async function issueInvite(
    db: Database,
    storeId: string,
    raw: string | undefined,
    command: Invite,
    key: Buffer,
) {
    const result = await write(db, async (tx) => {
        await lockStore(tx, storeId);
        await manager(tx, raw, storeId);
        const scope = { storeId, authorId: storeId, kind: 'invite', id: command.operationId };
        const { label } = command;
        return idempotent(tx, scope, { label }, async () => {
            const capacity = await first<{ full: boolean; lifetimeFull: boolean }>(
                tx,
                sql`
                    SELECT count(*) FILTER (WHERE e.status IN ('active', 'draining') OR
                        (e.status = 'invited' AND c.expires_at > ${moment})) >= 20 AS full,
                        count(*) >= 100 AS "lifetimeFull"
                    FROM enrollments e LEFT JOIN enrollment_claims c ON c.store_id = e.store_id AND c.enrollment_id = e.id
                    WHERE e.store_id = ${storeId}
                `,
            );
            if (capacity?.lifetimeFull)
                return problem(409, 'terminal_history_limit', 'This workspace has reached its lifetime invitation limit.');
            if (capacity?.full) return problem(409, 'terminal_limit', 'This workspace has reached its terminal limit.');
            const enrollmentId = randomUUID();
            const ticket = token();
            const { revision } = await append(tx, storeId, 'invited', { enrollmentId, label });
            await tx.execute(sql`
                INSERT INTO enrollments (store_id, id, label, status, lifecycle_revision)
                VALUES (${storeId}, ${enrollmentId}, ${label}, 'invited', ${revision})
            `);
            const claim = await first<{ expiresAt: string }>(
                tx,
                sql`
                    INSERT INTO enrollment_claims (ticket_digest, store_id, enrollment_id, expires_at)
                    VALUES (${digest(ticket)}, ${storeId}, ${enrollmentId}, ${moment} + interval '10 minutes')
                    RETURNING expires_at AS "expiresAt"
                `,
            );
            if (!claim) throw new Error('Invite was not created.');
            return {
                status: 201,
                body: {
                    enrollmentId,
                    sealed: encryptTicket(ticket, key),
                    expiresAt: new Date(claim.expiresAt).toISOString(),
                },
            };
        });
    });
    if (result.status !== 201) return result;
    const { enrollmentId, expiresAt, sealed } = result.body as {
        enrollmentId: string;
        expiresAt: string;
        sealed: string;
    };
    if (Date.parse(expiresAt) <= Date.now())
        return problem(410, 'invite_expired', 'Create a new invite for this counter.');
    try {
        return { status: 201, body: { enrollmentId, expiresAt, ticket: decryptTicket(sealed, key) } };
    } catch {
        // A rotated deployment secret cannot recover an earlier sealed invite.
        return problem(410, 'invite_expired', 'Create a new invite for this counter.');
    }
}

export async function claimTerminal(db: Database, raw: string | undefined, command: Claim): Promise<Provisioned> {
    if (!raw || (await session(db, raw)).role !== 'terminal') throw unauthorized();
    const ticketHash = digest(command.ticket);
    const target = await first<{ storeId: string }>(
        db,
        sql`SELECT store_id AS "storeId" FROM enrollment_claims WHERE ticket_digest = ${ticketHash}`,
    );
    if (!target) throw missing();
    const { storeId } = target;
    return write(db, async (tx) => {
        await lockStore(tx, storeId);
        const current = await session(tx, raw, true);
        if (current.role !== 'terminal') throw unauthorized();
        const claim = await first<{
            enrollmentId: string;
            claimId: string | null;
            claimedSession: string | null;
            expired: boolean;
        }>(
            tx,
            sql`
                SELECT enrollment_id AS "enrollmentId", claim_id AS "claimId", claimed_session AS "claimedSession", expires_at <= ${moment} AS expired
                FROM enrollment_claims WHERE ticket_digest = ${ticketHash} AND store_id = ${storeId}
            `,
        );
        if (!claim) throw missing();
        const device = await enrollment(tx, storeId, claim.enrollmentId);
        if (!device) throw missing();
        let { status, lifecycleRevision } = device;
        if (claim.claimId) {
            if (
                claim.claimId !== command.claimId ||
                claim.claimedSession !== digest(raw) ||
                current.installId !== command.installId
            ) {
                throw new RequestError(409, 'invite_claimed', 'This invitation already belongs to another terminal.');
            }
        } else {
            if (claim.expired) throw new RequestError(410, 'invite_expired', 'Ask the manager for a fresh invitation.');
            if (current.storeId || status !== 'invited')
                throw new RequestError(
                    409,
                    'enrollment_unavailable',
                    'This browser or invite already has an enrollment.',
                );
            const bound = await first(
                tx,
                sql`SELECT id FROM enrollments WHERE store_id = ${storeId} AND install_id = ${command.installId}`,
            );
            if (bound) throw new RequestError(409, 'install_exists', 'This installation is already enrolled.');
            const result = await append(tx, storeId, 'activated', { enrollmentId: device.id, label: device.label });
            status = 'active';
            lifecycleRevision = result.revision;
            await tx.execute(sql`
                UPDATE enrollments SET status = 'active', install_id = ${command.installId}, lifecycle_revision = ${lifecycleRevision}
                WHERE store_id = ${storeId} AND id = ${device.id}
            `);
            await tx.execute(
                sql`UPDATE enrollment_claims SET claim_id = ${command.claimId}, claimed_session = ${digest(raw)} WHERE ticket_digest = ${ticketHash}`,
            );
            await tx.execute(sql`
                UPDATE sessions SET store_id = ${storeId}, enrollment_id = ${device.id}, install_id = ${command.installId},
                expires_at = (SELECT expires_at FROM stores WHERE id = ${storeId}) WHERE digest = ${digest(raw)}
            `);
        }
        if (status === 'invited') throw new Error('A completed claim must have an enrolled state.');
        return {
            storeId,
            enrollmentId: device.id,
            label: device.label,
            protocolVersion,
            state: status,
            lifecycleRevision,
            catalog: await catalog(tx, storeId),
        };
    });
}

export async function changeLifecycle(
    db: Database,
    raw: string | undefined,
    storeId: string,
    enrollmentId: string,
    operationId: string,
    state: 'draining' | 'revoked',
) {
    return write(db, async (tx) => {
        await lockStore(tx, storeId);
        await manager(tx, raw, storeId);
        return idempotent(
            tx,
            { storeId, authorId: storeId, kind: 'state', id: operationId },
            { enrollmentId, state },
            async () => {
                const target = await enrollment(tx, storeId, enrollmentId);
                if (!target) return problem(404, 'scope_not_found', 'This terminal is outside the workspace.');
                if (!canChangeLifecycle(target.status, state))
                    return problem(409, 'invalid_lifecycle', 'The requested state would reopen a terminal.');
                if (target.status === state)
                    return { status: 200, body: { state, revision: target.lifecycleRevision } };
                const { revision } = await append(tx, storeId, state, { enrollmentId, label: target.label });
                await tx.execute(
                    sql`UPDATE enrollments SET status = ${state}, lifecycle_revision = ${revision} WHERE store_id = ${storeId} AND id = ${enrollmentId}`,
                );
                return { status: 200, body: { state, revision } };
            },
        );
    });
}
