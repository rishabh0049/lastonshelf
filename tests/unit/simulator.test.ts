import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { EscrowSimulation, distribute, evaluate, replayLastUnit } from '@lastonshelf/simulator';

type Unit = { sku: string; terminal?: string; grant?: number; wallet?: boolean; sold?: number; posted?: boolean };
type Action = { kind: string; device: string; item: string; id: number; qty: number };

function independentlyReplay(actions: readonly Action[]) {
    const devices = ['A', 'B'];
    const items = ['water', 'book'];
    const simulation = new EscrowSimulation(
        new Map([
            ['water', 7],
            ['book', 7],
        ]),
        devices,
    );
    const physical: Unit[] = items.flatMap((sku) => Array.from({ length: 7 }, () => ({ sku })));
    const issued = new Set<number>();
    const accepted = new Set<string>();
    const lost = new Set<string>();
    const delivered = new Set<number>();
    for (const [step, action] of actions.entries()) {
        const { kind, device, item, id, qty } = action;
        const saleKey = `${device}/${id}`;
        switch (kind) {
            case 'issue': {
                const units = physical.filter((unit) => unit.sku === item && unit.terminal === undefined).slice(0, qty);
                const succeeds = !lost.has(device) && units.length === qty;
                expect(simulation.issue(`${step}`, device, item, qty)).toBe(succeeds);
                if (succeeds) {
                    issued.add(step);
                    for (const unit of units) {
                        unit.terminal = device;
                        unit.grant = step;
                    }
                }
                break;
            }
            case 'deliver': {
                const units = physical.filter((unit) => unit.grant === id);
                const succeeds = issued.has(id) && !lost.has(units[0].terminal!);
                expect(simulation.deliver(`${id}`)).toBe(succeeds);
                if (succeeds && !delivered.has(id)) {
                    delivered.add(id);
                    for (const unit of units) unit.wallet = true;
                }
                break;
            }
            case 'sale': {
                if (accepted.has(saleKey)) break;
                const primary = physical
                    .filter(
                        (unit) =>
                            unit.sku === item && unit.terminal === device && unit.wallet && unit.sold === undefined,
                    )
                    .slice(0, qty);
                const secondary = physical
                    .filter(
                        (unit) =>
                            unit.sku !== item && unit.terminal === device && unit.wallet && unit.sold === undefined,
                    )
                    .slice(0, id % 2);
                const lines = [
                    { skuId: item, quantity: qty },
                    ...(id % 2 ? [{ skuId: item === 'water' ? 'book' : 'water', quantity: 1 }] : []),
                ];
                const succeeds = !lost.has(device) && primary.length === qty && secondary.length === id % 2;
                expect(simulation.sell(`${id}`, device, lines)).toBe(succeeds);
                if (succeeds) {
                    accepted.add(saleKey);
                    for (const unit of [...primary, ...secondary]) unit.sold = id;
                    expect(simulation.sell(`${id}`, device, lines)).toBe(true);
                }
                break;
            }
            case 'post': {
                const succeeds = !lost.has(device) && accepted.has(saleKey);
                expect(simulation.post(`${id}`, device)).toBe(succeeds);
                if (succeeds)
                    for (const unit of physical) if (unit.terminal === device && unit.sold === id) unit.posted = true;
                break;
            }
            case 'lose':
                lost.add(device);
                simulation.quarantined.add(device);
                break;
        }
        for (const sku of items) {
            const units = physical.filter((unit) => unit.sku === sku);
            const free = units.filter((unit) => unit.terminal === undefined).length;
            const posted = units.filter((unit) => unit.posted).length;
            expect(simulation.free.get(sku)).toBe(free);
            expect(simulation.posted.get(sku) ?? 0).toBe(posted);
            const inTransit = [...simulation.grants.values()]
                .filter((g) => g.skuId === sku && !g.delivered)
                .reduce((sum, item) => sum + item.quantity, 0);
            const sold = [...simulation.receipts.values()]
                .flatMap(({ lines }) => lines)
                .filter((line) => line.skuId === sku)
                .reduce((sum, line) => sum + line.quantity, 0);
            const wallet = devices.reduce(
                (sum, terminal) => sum + (simulation.wallets.get(terminal)!.get(sku) ?? 0),
                0,
            );
            const outstanding = devices.reduce(
                (sum, terminal) => sum + (simulation.budgets.get(terminal)!.get(sku) ?? 0),
                0,
            );
            for (const terminal of devices) {
                expect(simulation.wallets.get(terminal)!.get(sku) ?? 0).toBe(
                    units.filter((unit) => unit.terminal === terminal && unit.wallet && unit.sold === undefined).length,
                );
                expect(simulation.budgets.get(terminal)!.get(sku) ?? 0).toBe(
                    units.filter((unit) => unit.terminal === terminal && !unit.posted).length,
                );
            }
            expect(free + inTransit + wallet + sold).toBe(7);
            expect(free + outstanding + posted).toBe(7);
        }
    }
    for (const [key, receipt] of simulation.receipts) {
        if (lost.has(receipt.terminal)) continue;
        const [, id] = JSON.parse(key) as [string, string];
        expect(simulation.post(id, receipt.terminal)).toBe(true);
        expect(simulation.post(id, receipt.terminal)).toBe(true);
        expect(simulation.acknowledge(id, receipt.terminal)).toBe(true);
        expect(receipt.posted && receipt.acknowledged).toBe(true);
    }
}

describe('deterministic replay and independent invariant checks', () => {
    it('matches the unit-identity oracle after every scheduled action', { timeout: 30_000 }, () => {
        const actions = fc.array(
            fc.record({
                kind: fc.constantFrom('issue', 'issue', 'deliver', 'deliver', 'sale', 'sale', 'post', 'post', 'lose'),
                device: fc.constantFrom('A', 'B'),
                item: fc.constantFrom('water', 'book'),
                id: fc.integer({ min: 0, max: 18 }),
                qty: fc.integer({ min: 1, max: 3 }),
            }),
            { minLength: 10, maxLength: 60 },
        );
        const warmup: Action[] = [
            { kind: 'issue', device: 'A', item: 'water', id: 0, qty: 2 },
            { kind: 'deliver', device: 'A', item: 'water', id: 0, qty: 1 },
            { kind: 'issue', device: 'B', item: 'book', id: 0, qty: 3 },
            { kind: 'deliver', device: 'A', item: 'water', id: 2, qty: 1 },
        ];
        fc.assert(
            fc.property(actions, (schedule) => independentlyReplay([...warmup, ...schedule])),
            {
                seed: Number(process.env.REPLAY_SEED ?? '42191'),
                numRuns: Number(process.env.REPLAY_RUNS ?? '175'),
            },
        );
    });

    it('replays exactly and exposes the extra promises made from cached copies', () => {
        const first = replayLastUnit(0);
        expect(replayLastUnit(0)).toEqual(first);
        expect(first.stale).toMatchObject({ accepted: 3, excess: 2, refused: 0 });
        expect(first.escrow).toMatchObject({ accepted: 1, excess: 0, refused: 2, posted: 1 });
    });

    it('allocates integer units with stable ties and compares paired held-out windows', () => {
        expect(distribute(2, { C: 0, A: 0, B: 0 })).toEqual({ A: 1, B: 1, C: 0 });
        const run = evaluate('shift', 42);
        expect(run.results).toHaveLength(4);
        expect(run.windowCount).toBe(24);
        for (const entry of run.results) {
            expect(entry.oversold).toBe(0);
            expect(entry.accepted + entry.unspent).toBe(run.stock * run.windowCount);
            expect(
                entry.windows.every(
                    ({ grants }) => Object.values(grants).reduce((sum, total) => sum + total, 0) === run.stock,
                ),
            ).toBe(true);
        }
        expect(run.results.find(({ strategy }) => strategy === 'exponential')!.accepted).toBeGreaterThan(
            run.results[0].accepted,
        );
    });
});
