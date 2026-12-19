import { describe, expect, it } from 'vitest';
import { debitBasket, normalizeBasket } from '@lastonshelf/domain';
import { canonicalSale, revision, saleSchema } from '@lastonshelf/protocol';

describe('checkout rules and wire format', () => {
    const a = '00000000-0000-4000-8000-00000000000a';
    const b = '00000000-0000-4000-8000-00000000000b';

    it('consolidates duplicate lines, checks whole baskets and leaves its input intact', () => {
        const lines = [
            { skuId: b, quantity: 2 },
            { skuId: a, quantity: 1 },
            { skuId: a, quantity: 2 },
        ];
        expect(normalizeBasket(lines)).toEqual([
            { skuId: a, quantity: 3 },
            { skuId: b, quantity: 2 },
        ]);
        const balances = new Map([
            [a, 3],
            [b, 1],
        ]);
        expect(() => debitBasket(balances, lines)).toThrow('1 more units');
        expect([...balances]).toEqual([
            [a, 3],
            [b, 1],
        ]);
        expect(() =>
            normalizeBasket([
                { skuId: a, quantity: 1_000_000_000 },
                { skuId: a, quantity: 1 },
            ]),
        ).toThrow();
    });

    it('validates bigint bounds and rejects alternate wire encodings without throwing', () => {
        for (const value of ['abc', '01', '1e9', '-1', '9223372036854775808', '1\n'])
            expect(revision.safeParse(value).success).toBe(false);
        expect(revision.parse('9223372036854775807')).toBe('9223372036854775807');
        const sale = {
            operationId: a,
            occurredAt: '2026-12-16T00:00:00.000Z',
            deviceSeq: '10',
            lines: [
                { skuId: b, quantity: 2 },
                { skuId: a, quantity: 1 },
            ],
        };
        expect(canonicalSale(saleSchema.parse(sale)).lines[0].skuId).toBe(a);
        expect(saleSchema.safeParse({ ...sale, deviceSeq: '0' }).success).toBe(false);
        expect(saleSchema.safeParse({ ...sale, lines: [sale.lines[0], sale.lines[0]] }).success).toBe(false);
        expect(saleSchema.safeParse({ ...sale, occurredAt: '2026-02-30T00:00:00.000Z' }).success).toBe(false);
    });
});
