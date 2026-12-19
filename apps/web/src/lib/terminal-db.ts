import { Dexie, liveQuery } from 'dexie';
import type { Table } from 'dexie';
import { addUnits, debitBasket, DomainError, normalizeBasket, sameBasket } from '@lastonshelf/domain';
import type { Line } from '@lastonshelf/domain';
import { changesSchema, maxCounter, protocolVersion, saleSchema } from '@lastonshelf/protocol';
import type { Acknowledgment, Claim, Grant, Provisioned, Sale } from '@lastonshelf/protocol';

type PendingClaim = { key: 'current'; mode: 'provisioning'; claim: Claim };
export type Ready = Provisioned & {
    key: 'current';
    mode: 'ready';
    installId: string;
    after: string;
    through?: string;
    nextSequence: string;
    lastSyncAt?: string;
    blocked?: string;
};
export type TerminalState = PendingClaim | Ready;
type DeliveryState = 'pending' | 'confirmed' | 'reconciliation';
export type Receipt = Sale & { state: DeliveryState; acknowledgment?: Acknowledgment; problem?: string };
type Queued = { operationId: string; sequenceKey: string; sale: Sale; state: DeliveryState };
type Wallet = Line;

const reconciliationMessage = 'Review the rejected receipt with the manager before further checkout.';

export function checkoutBlock(state: Ready, reconciliationRequired: boolean): string | undefined {
    if (reconciliationRequired) return reconciliationMessage;
    // Older clients could persist this message separately from the receipt outcome.
    return state.blocked === reconciliationMessage ? undefined : state.blocked;
}

export class TerminalStorage extends Dexie {
    declare terminal: Table<TerminalState, 'current'>;
    declare wallets: Table<Wallet, string>;
    declare receipts: Table<Receipt, string>;
    declare outbox: Table<Queued, string>;
    declare appliedGrants: Table<Grant, string>;

    constructor(name = 'lastonshelf-terminal') {
        super(name, { chromeTransactionDurability: 'strict' });
        this.version(1).stores({
            terminal: 'key',
            wallets: 'skuId',
            receipts: 'operationId,&deviceSeq',
            outbox: 'operationId,&sequenceKey,[state+sequenceKey]',
            appliedGrants: 'grantId',
        });
        // A newer page can upgrade after old tabs relinquish their database connection.
        this.on('versionchange', () => this.close());
    }

    observe() {
        return liveQuery(() =>
            this.transaction('r', this.terminal, this.wallets, this.receipts, this.outbox, async () => ({
                state: await this.terminal.get('current'),
                wallets: await this.wallets.toArray(),
                receipts: await this.receipts.toArray(),
                reconciliationRequired: Boolean(await this.firstQueued('reconciliation')),
            })),
        );
    }

    beginClaim(ticket: string): Promise<Claim> {
        return this.transaction('rw', this.terminal, async () => {
            const current = await this.terminal.get('current');
            if (current?.mode === 'ready')
                throw new DomainError('already_enrolled', 'This browser already has a counter.');
            if (current) return current.claim;
            const claim = { ticket, installId: crypto.randomUUID(), claimId: crypto.randomUUID() };
            await this.terminal.add({ key: 'current', mode: 'provisioning', claim });
            return claim;
        });
    }

    finishClaim(claim: Claim, response: Provisioned): Promise<void> {
        return this.transaction('rw', this.terminal, async () => {
            const current = await this.terminal.get('current');
            if (current?.mode !== 'provisioning' || current.claim.claimId !== claim.claimId) return;
            if (response.protocolVersion !== protocolVersion)
                throw new DomainError('protocol_mismatch', 'Reload online to complete this counter setup.');
            await this.terminal.put({
                ...response,
                installId: claim.installId,
                key: 'current',
                mode: 'ready',
                after: '0',
                nextSequence: '1',
            });
        });
    }

    discardClaim(claimId: string): Promise<void> {
        return this.transaction('rw', this.terminal, async () => {
            const current = await this.terminal.get('current');
            if (current?.mode === 'provisioning' && current.claim.claimId === claimId)
                await this.terminal.delete('current');
        });
    }

    checkout(operationId: string, input: readonly Line[], occurredAt = new Date().toISOString()): Promise<Receipt> {
        const lines = normalizeBasket(input);
        return this.transaction('rw', this.terminal, this.wallets, this.outbox, this.receipts, async () => {
            const existing = await this.receipts.get(operationId);
            if (existing) {
                if (!sameBasket(existing.lines, lines))
                    throw new DomainError('operation_conflict', 'This checkout ID belongs to another basket.');
                return existing;
            }
            const state = await this.terminal.get('current');
            if (state?.mode !== 'ready' || state.state !== 'active' || state.protocolVersion !== protocolVersion) {
                throw new DomainError('checkout_disabled', 'This counter is unavailable for checkout.');
            }
            const block = checkoutBlock(state, Boolean(await this.firstQueued('reconciliation')));
            if (block) throw new DomainError('checkout_disabled', block);
            if (BigInt(state.nextSequence) > maxCounter)
                throw new DomainError('sequence_exhausted', 'This counter requires a replacement enrollment.');
            const items = new Set(state.catalog.map(({ skuId }) => skuId));
            if (lines.some(({ skuId }) => !items.has(skuId)))
                throw new DomainError('unknown_item', 'An item is outside this counter catalog.');
            const current = await this.wallets.bulkGet(lines.map(({ skuId }) => skuId));
            const remaining = debitBasket(
                new Map(current.flatMap((wallet) => (wallet ? [[wallet.skuId, wallet.quantity]] : []))),
                lines,
            );
            const sale = saleSchema.parse({ operationId, deviceSeq: state.nextSequence, occurredAt, lines });
            const receipt: Receipt = { ...sale, state: 'pending' };
            await this.wallets.bulkPut(remaining);
            await this.receipts.add(receipt);
            await this.outbox.add({
                operationId,
                sequenceKey: sale.deviceSeq.padStart(19, '0'),
                state: 'pending',
                sale,
            });
            await this.terminal.put({ ...state, nextSequence: (BigInt(state.nextSequence) + 1n).toString() });
            return receipt;
        });
    }

    applyPage(base: Ready, payload: unknown): Promise<boolean> {
        const page = changesSchema.parse(payload);
        if (
            page.enrollmentId !== base.enrollmentId ||
            (base.through && base.through !== page.through) ||
            BigInt(page.through) < BigInt(page.nextAfter) ||
            BigInt(page.nextAfter) < BigInt(base.after) ||
            (page.hasMore ?
                BigInt(page.nextAfter) <= BigInt(base.after) ||
                page.nextAfter === page.through ||
                page.grants.at(-1)?.revision !== page.nextAfter
            :   page.nextAfter !== page.through)
        ) {
            throw new DomainError('invalid_grant_page', 'This terminal received an invalid checkpoint.');
        }
        return this.transaction('rw', this.terminal, this.wallets, this.appliedGrants, async () => {
            const state = await this.terminal.get('current');
            if (
                state?.mode !== 'ready' ||
                state.installId !== base.installId ||
                state.after !== base.after ||
                state.through !== base.through
            )
                return false;
            const catalog = new Set(state.catalog.map(({ skuId }) => skuId));
            let previous = BigInt(base.after);
            for (const grant of page.grants) {
                const currentRevision = BigInt(grant.revision);
                if (
                    grant.enrollmentId !== state.enrollmentId ||
                    !catalog.has(grant.skuId) ||
                    currentRevision <= previous ||
                    currentRevision > BigInt(page.nextAfter)
                ) {
                    throw new DomainError('invalid_grant', 'This terminal received an invalid grant.');
                }
                previous = currentRevision;
                const existing = await this.appliedGrants.get(grant.grantId);
                if (existing) {
                    if (
                        existing.enrollmentId !== grant.enrollmentId ||
                        existing.skuId !== grant.skuId ||
                        existing.quantity !== grant.quantity ||
                        existing.revision !== grant.revision
                    ) {
                        throw new DomainError('grant_conflict', 'A grant was delivered with conflicting details.');
                    }
                    continue;
                }
                const available = (await this.wallets.get(grant.skuId))?.quantity ?? 0;
                await this.wallets.put({ skuId: grant.skuId, quantity: addUnits(available, grant.quantity) });
                await this.appliedGrants.add(grant);
            }
            const rank = { invited: 0, active: 1, draining: 2, revoked: 3 };
            const updated =
                BigInt(page.lifecycleRevision) > BigInt(state.lifecycleRevision) &&
                rank[page.state] >= rank[state.state];
            await this.terminal.put({
                ...state,
                after: page.nextAfter,
                through: page.hasMore ? page.through : undefined,
                state: updated && state.state !== 'revoked' ? page.state : state.state,
                lifecycleRevision: updated ? page.lifecycleRevision : state.lifecycleRevision,
            });
            return true;
        });
    }

    private firstQueued(state: DeliveryState) {
        return this.outbox.where('[state+sequenceKey]').between([state, Dexie.minKey], [state, Dexie.maxKey]).first();
    }

    nextPending(): Promise<Queued | undefined> {
        return this.transaction('r', this.outbox, async () => {
            const pending = await this.firstQueued('pending');
            const blocked = await this.firstQueued('reconciliation');
            return blocked && (!pending || blocked.sequenceKey < pending.sequenceKey) ? blocked : pending;
        });
    }

    settle(
        enrollmentId: string,
        operationId: string,
        outcome: Acknowledgment | string,
    ): Promise<DeliveryState | undefined> {
        return this.transaction('rw', this.terminal, this.outbox, this.receipts, async () => {
            const state = await this.terminal.get('current');
            if (state?.mode !== 'ready' || state.enrollmentId !== enrollmentId) return;
            const item = await this.outbox.get(operationId);
            const receipt = await this.receipts.get(operationId);
            if (!item || !receipt) return;
            if (item.state === 'confirmed') return item.state;
            if (typeof outcome === 'string') {
                if (item.state === 'reconciliation') return item.state;
                await this.outbox.put({ ...item, state: 'reconciliation' });
                await this.receipts.put({ ...receipt, state: 'reconciliation', problem: outcome });
                return 'reconciliation';
            }
            if (outcome.enrollmentId !== enrollmentId || outcome.operationId !== operationId)
                throw new DomainError('invalid_ack', 'The response belongs to a different receipt.');
            await this.outbox.put({ ...item, state: 'confirmed' });
            await this.receipts.put({ ...receipt, state: 'confirmed', acknowledgment: outcome, problem: undefined });
            return 'confirmed';
        });
    }

    updateStatus(installId: string, patch: { lastSyncAt?: string; blocked?: string; revoked?: boolean }) {
        return this.transaction('rw', this.terminal, async () => {
            const state = await this.terminal.get('current');
            if (state?.mode !== 'ready' || state.installId !== installId) return;
            await this.terminal.put({
                ...state,
                state: patch.revoked ? 'revoked' : state.state,
                lastSyncAt: patch.lastSyncAt ?? state.lastSyncAt,
                blocked: patch.blocked ?? state.blocked,
            });
        });
    }
}
