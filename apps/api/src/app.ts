import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import Fastify, { LogController } from 'fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import ipaddr from 'ipaddr.js';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
    allocationApprovalSchema,
    claimSchema,
    cursorSchema,
    forecastSchema,
    grantSchema,
    investigationSchema,
    inviteSchema,
    lifecycleSchema,
    recentLedgerCursorSchema,
    replaySchema,
    revision,
    saleSchema,
    scenario,
    uuid,
} from '@lastonshelf/protocol';
import type { LedgerEvent, ManagerDashboard } from '@lastonshelf/protocol';
import { counters, demandFixture, distribute, forecast } from '@lastonshelf/simulator';
import { databaseReady, dbCode, first, migrationManifest, readSnapshot } from './database.ts';
import type { Database } from './database.ts';
import {
    changeLifecycle,
    claimTerminal,
    createWorkspace,
    issueInvite,
    lifetimeSeconds,
    manager,
    openTerminalSession,
} from './enrollment.ts';
import { RequestError, missing } from './errors.ts';
import { approveAllocation, confirmContact, grantRights, inventory, postSale, pullChanges, stockAtRevision } from './inventory.ts';
import { investigator } from './investigation.ts';
import type { InvestigationModel } from './investigation.ts';
import { getRevision, ledgerPage, recentLedgerPage } from './ledger.ts';
import type { OperationResult } from './ledger.ts';
import { replayRunner } from './replays.ts';
import { exposeShell } from './shell.ts';

const managerCookie = 'los_manager';
const terminalCookie = 'los_terminal';
const storeParams = z.strictObject({ storeId: uuid });
const deviceParams = storeParams.extend({ enrollmentId: uuid });
const bodyScenario = z.strictObject({ scenario });
const reportSchema = z.strictObject({ appliedThrough: revision });

export type AppOptions = {
    db: Database;
    origin: string;
    secret: string;
    staticRoot?: string;
    logger?: boolean;
    rateLimits?: boolean;
    workspaceLimit?: number;
    investigationModel?: InvestigationModel;
    trustRenderEdge?: boolean;
    maxConcurrentApiRequests?: number;
};

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
    const result = schema.safeParse(value);
    if (result.success) return result.data;
    const issue = result.error.issues[0];
    const field = issue?.path.map(String).join('.');
    throw new RequestError(
        400,
        'invalid_request',
        `${field ? `${field} — ` : ''}${issue?.message ?? 'Invalid request.'}`,
    );
}

function sendResult(reply: FastifyReply, result: OperationResult) {
    return reply
        .code(result.status)
        .send(result.status < 400 ? result.body : { ...result.body, requestId: reply.request.id });
}

function credentials(request: FastifyRequest) {
    const installId = request.headers['x-lastonshelf-install'];
    return { token: request.cookies[terminalCookie], installId: typeof installId === 'string' ? installId : undefined };
}

function rateLimitKey(request: FastifyRequest, trustRenderEdge: boolean): string {
    // The free public Render service receives internet traffic through Cloudflare. Never trust caller-supplied
    // X-Forwarded-For, and never use this edge header for authentication or for a direct/local connection.
    const edge = request.headers['cf-connecting-ip'];
    const address = trustRenderEdge && typeof edge === 'string' && isIP(edge) ? edge : request.ip;
    if (!isIP(address)) return 'unknown-peer';
    const parsed = ipaddr.process(address);
    return parsed.kind() === 'ipv4' ? parsed.toString() : `ipv6:${parsed.toByteArray().slice(0, 8).join('.')}`;
}

export async function createApp(options: AppOptions) {
    const { db } = options;
    const expected = new URL(options.origin);
    const migrations = await migrationManifest();
    if (options.secret.length < 32) throw new Error('APP_SECRET must have at least 32 characters.');
    const key = createHash('sha256').update(options.secret).digest();
    const app = Fastify({
        logger: options.logger ?? false,
        logController: new LogController({ disableRequestLogging: true }),
        requestIdHeader: false,
        bodyLimit: 32 * 1024,
        requestTimeout: 15_000,
    });
    const maxConcurrentApiRequests = options.maxConcurrentApiRequests ?? 64;
    if (!Number.isSafeInteger(maxConcurrentApiRequests) || maxConcurrentApiRequests < 1)
        throw new Error('API concurrency limit must be a positive integer.');
    let activeApiRequests = 0;
    const withApiCapacity = async <T,>(action: () => T | Promise<T>): Promise<T> => {
        if (activeApiRequests >= maxConcurrentApiRequests)
            throw new RequestError(429, 'api_busy', 'Request capacity is busy. Please retry shortly.', true);
        activeApiRequests += 1;
        try {
            return await action();
        } finally {
            // An aborted client connection does not cancel an already-started database transaction.
            activeApiRequests -= 1;
        }
    };
    const cookieOptions = {
        path: '/api/v1',
        sameSite: 'strict' as const,
        httpOnly: true,
        secure: expected.protocol === 'https:',
        maxAge: lifetimeSeconds,
    };
    const replay = replayRunner();
    const investigate = investigator(db, options.investigationModel);
    app.register(cookie);
    // Await the plugin: routes declared before it loads are never limited.
    if (options.rateLimits !== false)
        await app.register(rateLimit, {
            max: 1800,
            timeWindow: '1 minute',
            skipOnError: false,
            keyGenerator: (request) => rateLimitKey(request, options.trustRenderEdge === true),
        });
    // Workspaces are retained for days, so bound how many one address can create.
    const workspaceQuota =
        options.rateLimits === false ? undefined : app.createRateLimit({ max: 20, timeWindow: '1 day' });
    app.addHook('onRequest', async (_request, reply) => {
        reply
            .header('x-content-type-options', 'nosniff')
            .header('referrer-policy', 'no-referrer')
            .header('x-frame-options', 'DENY')
            .header('cross-origin-resource-policy', 'same-origin')
            .header('cross-origin-opener-policy', 'same-origin')
            .header('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
        if (expected.protocol === 'https:') reply.header('strict-transport-security', 'max-age=31536000');
    });
    if (options.logger)
        app.addHook('onResponse', async (request, reply) => {
            request.log.info(
                { method: request.method, route: request.routeOptions.url, statusCode: reply.statusCode, elapsedMs: reply.elapsedTime },
                'Request completed',
            );
        });
    app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
        if (error instanceof RequestError) {
            if (error.retryable) reply.header('retry-after', '2');
            return reply
                .code(error.status)
                .send({ code: error.code, message: error.message, retryable: error.retryable, requestId: request.id });
        }
        const status = error.statusCode;
        if (status && status >= 400 && status < 500) {
            const limited = status === 429;
            return reply.code(status).send({
                code: limited ? 'rate_limited' : 'invalid_request',
                message:
                    limited ? 'Request limit reached. Please wait and retry.' : 'The request could not be accepted.',
                retryable: limited,
                requestId: request.id,
            });
        }
        const transient = /^(08|40|53|57P)/.test(dbCode(error) ?? '');
        request.log.error(
            { errorName: error.name, dbCode: dbCode(error), route: request.routeOptions.url },
            'Request failed',
        );
        return reply.code(transient ? 503 : 500).send({
            code: transient ? 'temporarily_unavailable' : 'internal_error',
            message: 'The server could not complete the request.',
            retryable: true,
            requestId: request.id,
        });
    });

    app.get('/healthz', async () => ({ status: 'ok' }));
    app.get('/readyz', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (_request, reply) =>
        withApiCapacity(async () => {
            try {
                if (!(await databaseReady(db, migrations))) return reply.code(503).send({ status: 'unavailable' });
                return { status: 'ready' };
            } catch {
                return reply.code(503).send({ status: 'unavailable' });
            }
        }),
    );

    app.register(
        async (api) => {
            api.addHook('onRoute', (route) => {
                const handler = route.handler;
                route.handler = async function (request, reply) {
                    return withApiCapacity(() => handler.call(this, request, reply));
                };
            });
            api.addHook('onRequest', async (request, reply) => {
                reply.header('cache-control', 'no-store');
                if (request.method === 'POST' && request.headers.origin !== expected.origin) {
                    throw new RequestError(403, 'invalid_origin', 'Send writes from the LastOnShelf origin.');
                }
            });

            api.post(
                '/demo/workspaces',
                { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
                async (request, reply) => {
                    const input = parse(bodyScenario, request.body);
                    try {
                        const storeId = await manager(db, request.cookies[managerCookie]);
                        return reply.code(200).send({ storeId, revision: await getRevision(db, storeId) });
                    } catch (error) {
                        if (!(error instanceof RequestError) || error.code !== 'session_required') throw error;
                    }
                    const quota = await workspaceQuota?.(request);
                    if (quota && 'isExceeded' in quota && quota.isExceeded)
                        throw new RequestError(429, 'workspace_quota', 'Daily demo workspace limit reached. Try again later.');
                    const created = await createWorkspace(db, input.scenario, options.workspaceLimit);
                    reply.setCookie(managerCookie, created.raw, cookieOptions);
                    return reply.code(201).send({ storeId: created.storeId, revision: created.revision });
                },
            );
            api.get('/demo/workspace', async (request) => ({
                storeId: await manager(db, request.cookies[managerCookie]),
            }));

            api.post(
                '/terminal/session',
                { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
                async (request, reply) => {
                    const { installId } = parse(z.strictObject({ installId: uuid.optional() }), request.body);
                    const raw = await openTerminalSession(db, request.cookies[terminalCookie], installId);
                    return reply.setCookie(terminalCookie, raw, cookieOptions).code(204).send();
                },
            );
            api.post(
                '/terminal/claim',
                { config: { rateLimit: { max: 40, timeWindow: '1 minute' } } },
                async (request) => claimTerminal(db, request.cookies[terminalCookie], parse(claimSchema, request.body)),
            );
            api.get('/terminal/changes', async (request) =>
                pullChanges(db, credentials(request), parse(cursorSchema, request.query)),
            );
            api.post('/terminal/sales', async (request, reply) =>
                sendResult(reply, await postSale(db, credentials(request), parse(saleSchema, request.body))),
            );
            api.post('/terminal/sync-report', async (request, reply) => {
                await confirmContact(db, credentials(request), parse(reportSchema, request.body).appliedThrough);
                return reply.code(204).send();
            });

            api.register(
                async (stores) => {
                    stores.addHook('preHandler', async (request) =>
                        withApiCapacity(async () => {
                            const storeId = parse(uuid, (request.params as { storeId?: unknown }).storeId);
                            await manager(db, request.cookies[managerCookie], storeId);
                        }),
                    );
                    stores.post('/enrollment-invites', async (request, reply) => {
                        const { storeId } = parse(storeParams, request.params);
                        return sendResult(
                            reply,
                            await issueInvite(
                                db,
                                storeId,
                                request.cookies[managerCookie],
                                parse(inviteSchema, request.body),
                                key,
                            ),
                        );
                    });
                    stores.post('/enrollments/:enrollmentId/state', async (request, reply) => {
                        const { storeId, enrollmentId } = parse(deviceParams, request.params);
                        const { operationId, state } = parse(lifecycleSchema, request.body);
                        return sendResult(
                            reply,
                            await changeLifecycle(
                                db,
                                request.cookies[managerCookie],
                                storeId,
                                enrollmentId,
                                operationId,
                                state,
                            ),
                        );
                    });
                    stores.post('/grants', async (request, reply) => {
                        const { storeId } = parse(storeParams, request.params);
                        return sendResult(
                            reply,
                            await grantRights(
                                db,
                                request.cookies[managerCookie],
                                storeId,
                                parse(grantSchema, request.body),
                            ),
                        );
                    });
                    stores.post('/allocation-approvals', async (request, reply) => {
                        const { storeId } = parse(storeParams, request.params);
                        return sendResult(reply, await approveAllocation(db, request.cookies[managerCookie], storeId, parse(allocationApprovalSchema, request.body)));
                    });
                    stores.get('/inventory', async (request) =>
                        readSnapshot(db, async (tx) => {
                            const { storeId } = parse(storeParams, request.params);
                            await manager(tx, request.cookies[managerCookie], storeId);
                            return inventory(tx, storeId);
                        }),
                    );
                    stores.get('/dashboard', async (request): Promise<ManagerDashboard> =>
                        readSnapshot(db, async (tx) => {
                            const { storeId } = parse(storeParams, request.params);
                            await manager(tx, request.cookies[managerCookie], storeId);
                            const state = await inventory(tx, storeId);
                            return {
                                inventory: state,
                                ledger: await recentLedgerPage(tx, storeId, state.revision, {}),
                                investigationModel: options.investigationModel ?
                                    { provider: options.investigationModel.provider, model: options.investigationModel.model }
                                :   null,
                            };
                        }),
                    );
                    stores.get('/inventory/history', async (request) => {
                        const { storeId } = parse(storeParams, request.params);
                        const query = parse(z.strictObject({ at: revision }), request.query);
                        return stockAtRevision(db, request.cookies[managerCookie], storeId, query.at);
                    });
                    stores.get('/ledger', async (request) =>
                        readSnapshot(db, async (tx) => {
                            const { storeId } = parse(storeParams, request.params);
                            await manager(tx, request.cookies[managerCookie], storeId);
                            return ledgerPage(tx, storeId, parse(cursorSchema, request.query));
                        }),
                    );
                    stores.get('/ledger/recent', async (request) =>
                        readSnapshot(db, async (tx) => {
                            const { storeId } = parse(storeParams, request.params);
                            const cursor = parse(recentLedgerCursorSchema, request.query);
                            await manager(tx, request.cookies[managerCookie], storeId);
                            return recentLedgerPage(tx, storeId, await getRevision(tx, storeId), cursor);
                        }),
                    );
                    stores.get('/ledger/events/:eventId', async (request) =>
                        readSnapshot(db, async (tx) => {
                            const { storeId, eventId } = parse(storeParams.extend({ eventId: uuid }), request.params);
                            await manager(tx, request.cookies[managerCookie], storeId);
                            const event = await first<LedgerEvent>(
                                tx,
                                sql`
                                    SELECT revision::text AS revision, event_id AS "eventId", kind, recorded_at AS "recordedAt", payload
                                    FROM ledger_events WHERE store_id = ${storeId} AND event_id = ${eventId}
                                `,
                            );
                            if (!event) throw missing();
                            return { ...event, recordedAt: new Date(event.recordedAt).toISOString() };
                        }),
                    );
                    stores.post(
                        '/replays',
                        { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
                        async (request) => {
                            const input = parse(replaySchema, request.body);
                            return replay(input.scenario, input.seed);
                        },
                    );
                    stores.post('/allocation-preview', async (request) =>
                        readSnapshot(db, async (tx) => {
                            const { storeId } = parse(storeParams, request.params);
                            const input = parse(forecastSchema, request.body);
                            await manager(tx, request.cookies[managerCookie], storeId);
                            const snapshot = await inventory(tx, storeId);
                            const item = snapshot.stock.find(({ skuId }) => skuId === input.skuId);
                            if (!item) throw missing();
                            const targets = snapshot.enrollments
                                .filter(({ status }) => status === 'active')
                                .sort((a, b) => a.id.localeCompare(b.id));
                            const history = demandFixture('skew', input.seed, 12).map((sample) =>
                                Object.fromEntries(
                                    targets.map((device, index) => [
                                        device.id,
                                        sample[counters[index % counters.length]],
                                    ]),
                                ),
                            );
                            const grants = distribute(
                                item.unallocated,
                                forecast(
                                    targets.map(({ id }) => id),
                                    history,
                                    input.strategy,
                                ),
                            );
                            return {
                                asOfRevision: snapshot.revision,
                                skuId: item.skuId,
                                strategy: input.strategy,
                                input: 'synthetic-history',
                                seed: input.seed,
                                grants: targets.map(({ id, label }) => ({
                                    enrollmentId: id,
                                    label,
                                    quantity: grants[id],
                                })),
                            };
                        }),
                    );
                    stores.post(
                        '/investigations',
                        { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
                        async (request) => {
                            const { storeId } = parse(storeParams, request.params);
                            return investigate(
                                request.cookies[managerCookie],
                                storeId,
                                parse(investigationSchema, request.body),
                            );
                        },
                    );
                },
                { prefix: '/stores/:storeId' },
            );
            api.setNotFoundHandler((request, reply) =>
                reply.code(404).send({
                    code: 'route_not_found',
                    message: 'This route is unavailable.',
                    retryable: false,
                    requestId: request.id,
                }),
            );
        },
        { prefix: '/api/v1' },
    );

    if (options.staticRoot) await exposeShell(app, options.staticRoot);
    return app;
}
