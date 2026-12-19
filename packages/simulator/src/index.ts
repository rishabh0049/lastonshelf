import { EscrowSimulation } from './escrow.ts';
import { counters, evaluate, seededRandom } from './forecast.ts';
export { EscrowSimulation } from './escrow.ts';
export { counters, demandFixture, distribute, evaluate, forecast, seededRandom, strategies } from './forecast.ts';
export type { Strategy } from './forecast.ts';

type Trace = { at: number; counter: string; event: string; decision?: 'accepted' | 'refused'; order?: string };
type Step = { at: number; apply: () => void };

export function replayLastUnit(seed: number) {
    const engine = new EscrowSimulation(new Map([['SKU-001', 1]]), counters);
    const escrow: Trace[] = [];
    const stale: Trace[] = [];
    const queue: Step[] = [];
    const schedule = (at: number, apply: () => void) => queue.push({ at, apply });
    const holder = counters[0];
    const random = seededRandom(seed);
    const queueOrder = counters
        .map((counter) => ({ counter, priority: random() }))
        .sort((a, b) => a.priority - b.priority);
    const cached = new Map<string, number>(counters.map((counter) => [counter, 1]));
    schedule(0, () => {
        engine.issue('opening-grant', holder, 'SKU-001', 1);
        engine.deliver('opening-grant');
        escrow.push({ at: 0, counter: holder, event: 'One selling right reserved' });
    });
    schedule(1, () => {
        escrow.push({ at: 1, counter: 'All counters', event: 'Network partition begins' });
        stale.push({ at: 1, counter: 'All counters', event: 'Network partition begins with separate stock snapshots' });
    });
    for (const [index, { counter }] of queueOrder.entries()) {
        const at = 2 + index;
        schedule(at, () => {
            const decision =
                engine.sell(`sale-${counter}`, counter, [{ skuId: 'SKU-001', quantity: 1 }]) ? 'accepted' : 'refused';
            const staleDecision = cached.get(counter)! > 0 ? 'accepted' : 'refused';
            if (staleDecision === 'accepted') cached.set(counter, cached.get(counter)! - 1);
            escrow.push({
                at,
                counter,
                event: decision === 'accepted' ? 'Receipt committed locally' : 'Counter has zero selling rights',
                decision,
            });
            stale.push({ at, counter, event: 'Checked cached stock', decision: staleDecision });
        });
    }
    schedule(5, () =>
        escrow.push({ at: 5, counter: holder, event: 'Restart reads the pending receipt from the wallet store' }),
    );
    schedule(6, () => {
        engine.post(`sale-${holder}`, holder);
        escrow.push({ at: 6, counter: holder, event: 'Sale posts after reconnect, acknowledgment is lost' });
    });
    schedule(7, () => {
        engine.deliver('opening-grant');
        engine.post(`sale-${holder}`, holder);
        engine.acknowledge(`sale-${holder}`, holder);
        escrow.push({ at: 7, counter: holder, event: 'Replay returns the original result, receipt confirmed' });
    });
    queue.sort((a, b) => a.at - b.at);
    for (const step of queue) step.apply();
    const summarize = (events: Trace[]) => {
        const accepted = events.filter((item) => item.decision === 'accepted').length;
        return {
            accepted,
            refused: events.filter((item) => item.decision === 'refused').length,
            excess: Math.max(0, accepted - 1),
            events,
        };
    };
    return {
        scenario: 'last-unit' as const,
        version: 1,
        seed,
        stale: summarize(stale),
        escrow: { ...summarize(escrow), posted: engine.posted.get('SKU-001') ?? 0 },
    };
}

export function runReplay(scenario: 'last-unit' | 'skew' | 'shift', seed: number) {
    return scenario === 'last-unit' ? replayLastUnit(seed) : evaluate(scenario, seed);
}
