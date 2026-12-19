import { addUnits, debitBasket, DomainError, normalizeBasket, sameBasket } from '@lastonshelf/domain';
import type { Line } from '@lastonshelf/domain';

type Allocation = { terminal: string; skuId: string; quantity: number; delivered: boolean };
type Receipt = { terminal: string; lines: Line[]; posted: boolean; acknowledged: boolean };

/** In-memory adapter for virtual schedules. Database and browser adapters use the same basket rules. */
export class EscrowSimulation {
    readonly opening: ReadonlyMap<string, number>;
    readonly free: Map<string, number>;
    readonly wallets = new Map<string, Map<string, number>>();
    readonly budgets = new Map<string, Map<string, number>>();
    readonly posted = new Map<string, number>();
    readonly grants = new Map<string, Allocation>();
    readonly receipts = new Map<string, Receipt>();
    readonly quarantined = new Set<string>();

    constructor(opening: ReadonlyMap<string, number>, terminals: readonly string[]) {
        this.opening = new Map(opening);
        this.free = new Map(opening);
        for (const terminal of terminals) {
            this.wallets.set(terminal, new Map());
            this.budgets.set(terminal, new Map());
        }
    }

    issue(id: string, terminal: string, skuId: string, quantity: number): boolean {
        normalizeBasket([{ skuId, quantity }]);
        const previous = this.grants.get(id);
        if (previous) {
            if (previous.terminal !== terminal || previous.skuId !== skuId || previous.quantity !== quantity)
                throw new Error('Conflicting grant identity.');
            return true;
        }
        const current = this.free.get(skuId) ?? 0;
        const budget = this.budgets.get(terminal);
        if (!budget || this.quarantined.has(terminal) || current < quantity) return false;
        this.free.set(skuId, current - quantity);
        budget.set(skuId, addUnits(budget.get(skuId) ?? 0, quantity));
        this.grants.set(id, { terminal, skuId, quantity, delivered: false });
        return true;
    }

    deliver(id: string): boolean {
        const grant = this.grants.get(id);
        if (!grant || this.quarantined.has(grant.terminal)) return false;
        if (grant.delivered) return true;
        const wallet = this.wallets.get(grant.terminal)!;
        wallet.set(grant.skuId, addUnits(wallet.get(grant.skuId) ?? 0, grant.quantity));
        grant.delivered = true;
        return true;
    }

    sell(id: string, terminal: string, input: readonly Line[]): boolean {
        const key = JSON.stringify([terminal, id]);
        const lines = normalizeBasket(input);
        const existing = this.receipts.get(key);
        if (existing) {
            if (!sameBasket(existing.lines, lines)) throw new Error('Conflicting receipt identity.');
            return true;
        }
        const wallet = this.wallets.get(terminal);
        if (!wallet || this.quarantined.has(terminal)) return false;
        try {
            for (const line of debitBasket(wallet, lines)) wallet.set(line.skuId, line.quantity);
        } catch (error) {
            if (error instanceof DomainError && error.code === 'insufficient_rights') return false;
            throw error;
        }
        this.receipts.set(key, { terminal, lines, posted: false, acknowledged: false });
        return true;
    }

    post(id: string, terminal: string): boolean {
        const receipt = this.receipts.get(JSON.stringify([terminal, id]));
        if (!receipt || this.quarantined.has(terminal)) return false;
        if (receipt.posted) return true;
        const budget = this.budgets.get(terminal)!;
        for (const line of debitBasket(budget, receipt.lines)) budget.set(line.skuId, line.quantity);
        for (const { skuId, quantity } of receipt.lines)
            this.posted.set(skuId, addUnits(this.posted.get(skuId) ?? 0, quantity));
        receipt.posted = true;
        return true;
    }

    acknowledge(id: string, terminal: string): boolean {
        const receipt = this.receipts.get(JSON.stringify([terminal, id]));
        if (!receipt?.posted) return false;
        receipt.acknowledged = true;
        return true;
    }
}
