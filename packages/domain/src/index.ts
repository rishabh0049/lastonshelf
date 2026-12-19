export const MAX_QUANTITY = 1_000_000_000;
export const MAX_LINES = 20;

export type Line = { skuId: string; quantity: number };
export type Lifecycle = 'invited' | 'active' | 'draining' | 'revoked';

export class DomainError extends Error {
    readonly code: string;
    readonly skuId?: string;
    readonly available?: number;

    constructor(code: string, message: string, skuId?: string, available?: number) {
        super(message);
        this.code = code;
        this.skuId = skuId;
        this.available = available;
    }
}

export function compareText(left: string, right: string): number {
    return (
        left < right ? -1
        : left > right ? 1
        : 0
    );
}

export function addUnits(current: number, additional: number): number {
    const total = current + additional;
    if (!Number.isInteger(total) || total < 0 || total > MAX_QUANTITY) {
        throw new DomainError('invalid_quantity', 'Quantity exceeds the supported inventory range.');
    }
    return total;
}

export function normalizeBasket(lines: readonly Line[]): Line[] {
    if (lines.length === 0 || lines.length > MAX_LINES) {
        throw new DomainError('invalid_basket', `A basket must contain 1–${MAX_LINES} lines.`);
    }
    const quantities = new Map<string, number>();
    for (const { skuId, quantity } of lines) {
        if (!skuId || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
            throw new DomainError('invalid_quantity', 'Use a positive integer quantity for each item.', skuId);
        }
        quantities.set(skuId, addUnits(quantities.get(skuId) ?? 0, quantity));
    }
    return [...quantities].sort(([a], [b]) => compareText(a, b)).map(([skuId, quantity]) => ({ skuId, quantity }));
}

export function debitBasket(balance: ReadonlyMap<string, number>, lines: readonly Line[]): Line[] {
    return normalizeBasket(lines).map(({ skuId, quantity }) => {
        const available = balance.get(skuId) ?? 0;
        if (available < quantity) {
            throw new DomainError(
                'insufficient_rights',
                `This counter can sell ${available} more units of this item.`,
                skuId,
                available,
            );
        }
        return { skuId, quantity: available - quantity };
    });
}

export function canChangeLifecycle(current: Lifecycle, next: 'draining' | 'revoked'): boolean {
    return current === next || (next === 'draining' ? current === 'active' : current !== 'revoked');
}

export function sameBasket(left: readonly Line[], right: readonly Line[]): boolean {
    return (
        left.length === right.length &&
        left.every((line, index) => line.skuId === right[index].skuId && line.quantity === right[index].quantity)
    );
}
