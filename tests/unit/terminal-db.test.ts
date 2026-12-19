import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type { Provisioned } from '@lastonshelf/protocol';
import { checkoutBlock, TerminalStorage } from '../../apps/web/src/lib/terminal-db.ts';
import type { Ready } from '../../apps/web/src/lib/terminal-db.ts';

const skuId = crypto.randomUUID();
const skuB = crypto.randomUUID();
const enrolled: Provisioned = {
    storeId: crypto.randomUUID(),
    enrollmentId: crypto.randomUUID(),
    label: 'Counter A',
    state: 'active',
    lifecycleRevision: '1',
    protocolVersion: 1,
    catalog: [
        { skuId, code: 'A', label: 'A' },
        { skuId: skuB, code: 'B', label: 'B' },
    ],
};
const databases: TerminalStorage[] = [];
const makeStorage = (name: string = crypto.randomUUID()) => {
    const storage = new TerminalStorage(name);
    databases.push(storage);
    return storage;
};
const grantId = crypto.randomUUID();
const page = {
    grants: [{ skuId, grantId, enrollmentId: enrolled.enrollmentId, quantity: 1, revision: '2' }],
    enrollmentId: enrolled.enrollmentId,
    state: 'active',
    lifecycleRevision: '1',
    through: '2',
    nextAfter: '2',
    hasMore: false,
};

async function setup() {
    const storage = makeStorage();
    const claim = await storage.beginClaim('invite');
    await storage.finishClaim(claim, enrolled);
    const state = (await storage.terminal.get('current')) as Ready;
    return { storage, claim, state };
}

afterEach(async () => {
    const names = new Set(databases.map(({ name }) => name));
    for (const storage of databases.splice(0)) storage.close();
    for (const name of names) await new TerminalStorage(name).delete();
});

describe('terminal transaction boundaries', () => {
    it('applies a repeated grant page once and updates both tabs from persisted state', async () => {
        const { storage, state } = await setup();
        const tab = makeStorage(storage.name);
        expect((await Promise.all([storage.applyPage(state, page), tab.applyPage(state, page)])).sort()).toEqual([
            false,
            true,
        ]);
        expect(await tab.wallets.get(skuId)).toEqual({ skuId, quantity: 1 });
        expect(await storage.appliedGrants.count()).toBe(1);
        expect(((await storage.terminal.get('current')) as Ready).after).toBe('2');
    });

    it('serializes two tabs and preserves an idempotent receipt across a restart', async () => {
        const { storage, state, claim } = await setup();
        await storage.applyPage(state, page);
        const second = makeStorage(storage.name);
        const line = [{ skuId, quantity: 1 }];
        const operations = [crypto.randomUUID(), crypto.randomUUID()];
        const results = await Promise.allSettled([
            storage.checkout(operations[0], line),
            second.checkout(operations[1], line),
        ]);
        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        const winner = operations[results.findIndex(({ status }) => status === 'fulfilled')];
        await storage.finishClaim(claim, enrolled);
        storage.close();
        second.close();
        const restarted = makeStorage(storage.name);
        expect(await restarted.checkout(winner, line)).toMatchObject({
            operationId: winner,
            deviceSeq: '1',
            state: 'pending',
        });
        expect(await restarted.receipts.count()).toBe(1);
        expect(await restarted.outbox.count()).toBe(1);
        expect((await restarted.wallets.get(skuId))?.quantity).toBe(0);
        await expect(restarted.checkout(winner, [{ skuId, quantity: 2 }])).rejects.toMatchObject({
            code: 'operation_conflict',
        });
        const ack = {
            enrollmentId: enrolled.enrollmentId,
            operationId: winner,
            status: 'posted' as const,
            eventId: crypto.randomUUID(),
            revision: '3',
        };
        await restarted.settle(enrolled.enrollmentId, winner, ack);
        expect(await restarted.settle(enrolled.enrollmentId, winner, 'late failure')).toBe('confirmed');
        expect((await restarted.receipts.get(winner))?.state).toBe('confirmed');
        expect(await restarted.nextPending()).toBeUndefined();
    });

    it('blocks a new checkout after a rejection and restart with rights still available', async () => {
        const { storage, state } = await setup();
        await storage.applyPage(state, { ...page, grants: [{ ...page.grants[0], quantity: 3 }] });
        const lines = [{ skuId, quantity: 1 }];
        const first = await storage.checkout(crypto.randomUUID(), lines);
        const rejected = await storage.checkout(crypto.randomUUID(), lines);
        expect(await storage.settle(enrolled.enrollmentId, rejected.operationId, 'Synthetic rejection')).toBe(
            'reconciliation',
        );
        // No second status write takes place. The stored receipt outcome governs every tab after restart.
        storage.close();
        const reopened = makeStorage(storage.name);
        expect(((await reopened.terminal.get('current')) as Ready).blocked).toBeUndefined();
        expect((await reopened.nextPending())?.operationId).toBe(first.operationId);
        await expect(reopened.checkout(crypto.randomUUID(), lines)).rejects.toMatchObject({
            code: 'checkout_disabled',
        });
        expect(await reopened.checkout(rejected.operationId, lines)).toMatchObject({ state: 'reconciliation' });
        expect(await reopened.receipts.count()).toBe(2);
        expect((await reopened.wallets.get(skuId))?.quantity).toBe(1);
        expect(((await reopened.terminal.get('current')) as Ready).nextSequence).toBe('3');
    });

    it('rolls back a partial rejection and recovers a legacy pause after a confirmed replay', async () => {
        const { storage, state } = await setup();
        await storage.applyPage(state, { ...page, grants: [{ ...page.grants[0], quantity: 2 }] });
        const lines = [{ skuId, quantity: 1 }];
        const pending = await storage.checkout(crypto.randomUUID(), lines);
        const failWrite = () => {
            throw new Error('Synthetic receipt write failure');
        };
        storage.receipts.hook('updating', failWrite);
        try {
            await expect(
                storage.settle(enrolled.enrollmentId, pending.operationId, 'Synthetic rejection'),
            ).rejects.toThrow('Synthetic receipt write failure');
        } finally {
            storage.receipts.hook('updating').unsubscribe(failWrite);
        }
        expect((await storage.outbox.get(pending.operationId))?.state).toBe('pending');
        expect((await storage.receipts.get(pending.operationId))?.state).toBe('pending');

        await storage.settle(enrolled.enrollmentId, pending.operationId, 'Synthetic rejection');
        const block = checkoutBlock((await storage.terminal.get('current')) as Ready, true);
        await storage.updateStatus(state.installId, { blocked: block });
        await storage.settle(enrolled.enrollmentId, pending.operationId, {
            enrollmentId: enrolled.enrollmentId,
            operationId: pending.operationId,
            status: 'posted',
            eventId: crypto.randomUUID(),
            revision: '3',
        });
        expect(await storage.checkout(crypto.randomUUID(), lines)).toMatchObject({ deviceSeq: '2', state: 'pending' });
    });

    it('rolls back the wallet, sequence and receipt if a later outbox write fails', async () => {
        const { storage, state } = await setup();
        await storage.applyPage(state, page);
        const operationId = crypto.randomUUID();
        const lines = [{ skuId, quantity: 1 }];
        await expect(storage.checkout(operationId, [...lines, { skuId: skuB, quantity: 1 }])).rejects.toMatchObject({
            code: 'insufficient_rights',
        });
        await storage.outbox.add({
            operationId,
            sequenceKey: '0000000000000000001',
            state: 'pending',
            sale: { operationId, deviceSeq: '1', occurredAt: new Date().toISOString(), lines },
        });
        await expect(storage.checkout(operationId, lines)).rejects.toMatchObject({ name: 'ConstraintError' });
        expect(await storage.receipts.count()).toBe(0);
        expect((await storage.wallets.get(skuId))?.quantity).toBe(1);
        expect(((await storage.terminal.get('current')) as Ready).nextSequence).toBe('1');
    });

    it('rejects a grant outside the catalog atomically, and a draining wallet freezes checkout', async () => {
        const { storage, state } = await setup();
        const bad = {
            ...page,
            through: '3',
            nextAfter: '3',
            grants: [
                ...page.grants,
                { ...page.grants[0], grantId: crypto.randomUUID(), skuId: crypto.randomUUID(), revision: '3' },
            ],
        };
        await expect(storage.applyPage(state, bad)).rejects.toMatchObject({ code: 'invalid_grant' });
        expect(await storage.wallets.count()).toBe(0);
        expect(await storage.appliedGrants.count()).toBe(0);
        await storage.applyPage(state, { ...page, state: 'draining', lifecycleRevision: '3' });
        await expect(storage.checkout(crypto.randomUUID(), [{ skuId, quantity: 1 }])).rejects.toMatchObject({
            code: 'checkout_disabled',
        });
        expect((await storage.wallets.get(skuId))?.quantity).toBe(1);
    });
});
