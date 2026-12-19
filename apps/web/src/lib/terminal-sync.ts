import { acknowledgmentSchema, provisionSchema } from '@lastonshelf/protocol';
import { DomainError } from '@lastonshelf/domain';
import { api, ApiError } from './http.ts';
import type { TerminalStorage } from './terminal-db.ts';

export async function provision(db: TerminalStorage, ticket: string) {
    const complete = async () => {
        const claim = await db.beginClaim(ticket);
        await api('/terminal/session', { body: { installId: claim.installId } });
        try {
            const response = provisionSchema.parse(await api('/terminal/claim', { body: claim }));
            await db.finishClaim(claim, response);
        } catch (error) {
            if (
                error instanceof ApiError &&
                [
                    'invite_expired',
                    'scope_not_found',
                    'invite_claimed',
                    'invalid_request',
                    'enrollment_unavailable',
                    'install_exists',
                ].includes(error.code)
            ) {
                await db.discardClaim(claim.claimId);
            }
            throw error;
        }
    };
    if (navigator.locks) return navigator.locks.request('lastonshelf-terminal-enrollment', complete);
    return complete();
}

export async function syncTerminal(db: TerminalStorage): Promise<'complete' | 'more' | 'reconciliation'> {
    const initial = await db.terminal.get('current');
    if (initial?.mode !== 'ready' || initial.state === 'revoked') return 'complete';
    const { installId, enrollmentId } = initial;
    let reconciliation = false;
    try {
        for (let uploaded = 0; uploaded < 50; uploaded += 1) {
            const queued = await db.nextPending();
            if (!queued) break;
            if (queued.state === 'reconciliation') {
                reconciliation = true;
                break;
            }
            try {
                const ack = acknowledgmentSchema.parse(await api('/terminal/sales', { body: queued.sale, installId }));
                await db.settle(enrollmentId, queued.operationId, ack);
            } catch (error) {
                if (!(error instanceof ApiError) || ![400, 409].includes(error.status)) throw error;
                if ((await db.settle(enrollmentId, queued.operationId, error.message)) === 'reconciliation') {
                    reconciliation = true;
                    break;
                }
            }
        }
        for (let pulled = 0; pulled < 20; pulled += 1) {
            const state = await db.terminal.get('current');
            if (state?.mode !== 'ready' || state.installId !== installId) return 'complete';
            const query = new URLSearchParams({ after: state.after });
            if (state.through) query.set('through', state.through);
            const result = await api(`/terminal/changes?${query}`, { installId });
            if (!(await db.applyPage(state, result))) continue;
            const current = await db.terminal.get('current');
            if (current?.mode !== 'ready' || current.through) continue;
            if (reconciliation) return 'reconciliation';
            if (await db.nextPending()) return 'more';
            await api('/terminal/sync-report', { installId, body: { appliedThrough: current.after } });
            await db.updateStatus(installId, { lastSyncAt: new Date().toISOString() });
            return 'complete';
        }
        return 'more';
    } catch (error) {
        if (error instanceof ApiError && error.code === 'enrollment_revoked') {
            await db.updateStatus(installId, { revoked: true, blocked: error.message });
        } else if (error instanceof ApiError && error.code === 'session_required') {
            await db.updateStatus(installId, { blocked: error.message });
        } else if (error instanceof DomainError || (error instanceof Error && error.name === 'ZodError')) {
            await db.updateStatus(installId, {
                blocked: 'The sync protocol could not verify the response. Checkout is paused.',
            });
        }
        throw error;
    }
}

export function startTerminalSync(db: TerminalStorage, status: (message: string) => void) {
    let running = false;
    let stopped = false;
    let failures = 0;
    let retryAt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const schedule = (milliseconds: number) => {
        clearTimeout(retryTimer);
        if (!stopped)
            retryTimer = setTimeout(() => {
                void run();
            }, milliseconds);
    };
    const run = async () => {
        if (running || stopped) return;
        if (!navigator.onLine) {
            status('Offline · receipts stay on this counter');
            return;
        }
        if (Date.now() < retryAt) {
            schedule(retryAt - Date.now());
            return;
        }
        running = true;
        status('Syncing…');
        try {
            const result = await syncTerminal(db);
            if (stopped) return;
            failures = 0;
            status(
                result === 'reconciliation' ? 'Receipt needs reconciliation'
                : result === 'more' ? 'Syncing remaining changes…'
                : 'Connected',
            );
            if (result === 'more') schedule(125);
        } catch (error) {
            if (stopped) return;
            status(error instanceof ApiError ? error.message : 'Couldn’t reach the server · retrying');
            if (error instanceof DomainError || (error instanceof ApiError && [400, 401, 403].includes(error.status)))
                return;
            failures += 1;
            const backoff = Math.min(30_000, 500 * 2 ** Math.min(failures, 6)) + Math.random() * 150;
            const wait = Math.max(backoff, error instanceof ApiError ? error.retryAfterMs : 0);
            retryAt = Date.now() + wait;
            schedule(wait);
        } finally {
            running = false;
        }
    };
    const offline = () => status('Offline · receipts stay on this counter');
    const onVisible = () => {
        if (document.visibilityState === 'visible') void run();
    };
    const reconnect = () => {
        if (failures === 0 || !retryAt || retryAt - Date.now() < 5_000) retryAt = 0;
        void run();
    };
    const interval = setInterval(onVisible, 15_000);
    window.addEventListener('online', reconnect);
    window.addEventListener('offline', offline);
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    void run();
    return {
        run,
        stop() {
            stopped = true;
            clearInterval(interval);
            clearTimeout(retryTimer);
            window.removeEventListener('online', reconnect);
            window.removeEventListener('offline', offline);
            window.removeEventListener('focus', onVisible);
            document.removeEventListener('visibilitychange', onVisible);
        },
    };
}
