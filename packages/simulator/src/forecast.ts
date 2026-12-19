import { compareText } from '@lastonshelf/domain';

export const strategies = ['equal', 'historical', 'trailing', 'exponential'] as const;
export type Strategy = (typeof strategies)[number];
export type Demand = Record<string, number>;
export const counters = ['Counter A', 'Counter B', 'Counter C'] as const;

export function seededRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let value = Math.imul(state ^ (state >>> 15), state | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}

export function demandFixture(scenario: 'skew' | 'shift', seed: number, windows = 36): Demand[] {
    const random = seededRandom(seed);
    return Array.from({ length: windows }, (_, index) => {
        const means = scenario === 'shift' && index >= 22 ? [4, 10, 23] : [24, 9, 5];
        return Object.fromEntries(
            counters.map((counter, i) => [counter, Math.max(0, means[i] + Math.floor(random() * 9) - 4)]),
        );
    });
}

function mean(history: readonly Demand[], counter: string): number {
    if (!history.length) return 1;
    return history.reduce((sum, sample) => sum + (sample[counter] ?? 0), 0) / history.length;
}

export function forecast(counterIds: readonly string[], history: readonly Demand[], strategy: Strategy): Demand {
    return Object.fromEntries(
        counterIds.map((id) => {
            if (strategy === 'equal' || !history.length) return [id, 1];
            if (strategy === 'historical') return [id, mean(history, id)];
            if (strategy === 'trailing') return [id, mean(history.slice(-5), id)];
            const weighted = history
                .slice(1)
                .reduce((previous, sample) => 0.45 * (sample[id] ?? 0) + 0.55 * previous, history[0][id] ?? 0);
            return [id, weighted];
        }),
    );
}

export function distribute(units: number, weights: Demand): Demand {
    const ids = Object.keys(weights).sort(compareText);
    const total = ids.reduce((sum, id) => sum + weights[id], 0);
    const shares = ids.map((id) => {
        const exact = total > 0 ? (units * weights[id]) / total : units / ids.length;
        return { id, units: Math.floor(exact), fraction: exact - Math.floor(exact) };
    });
    const remaining = units - shares.reduce((sum, share) => sum + share.units, 0);
    shares.sort((a, b) => b.fraction - a.fraction || compareText(a.id, b.id));
    return Object.fromEntries(shares.map((share, index) => [share.id, share.units + Number(index < remaining)]));
}

export function evaluate(scenario: 'skew' | 'shift', seed: number, stock = 30) {
    const sequence = demandFixture(scenario, seed);
    const results = strategies.map((strategy) => {
        let accepted = 0;
        let refused = 0;
        let unspent = 0;
        let preventable = 0;
        let absoluteError = 0;
        const windows = [];
        for (let index = 12; index < sequence.length; index++) {
            const history = sequence.slice(0, index);
            const actual = sequence[index];
            const predicted = forecast(counters, history, strategy);
            const grants = distribute(stock, predicted);
            const sold = counters.reduce((sum, id) => sum + Math.min(actual[id], grants[id]), 0);
            const attempted = counters.reduce((sum, id) => sum + actual[id], 0);
            const pointForecast =
                strategy === 'equal' ?
                    mean(
                        history.map((sample) => ({ total: counters.reduce((sum, id) => sum + sample[id], 0) })),
                        'total',
                    ) / counters.length
                :   null;
            absoluteError += counters.reduce(
                (sum, id) => sum + Math.abs(actual[id] - (pointForecast ?? predicted[id])),
                0,
            );
            accepted += sold;
            refused += attempted - sold;
            unspent += stock - sold;
            preventable += Math.min(attempted, stock) - sold;
            windows.push({ window: index + 1, attempted, accepted: sold, grants });
        }
        return {
            strategy,
            accepted,
            refused,
            unspent,
            preventable,
            oversold: 0,
            meanAbsoluteError: absoluteError / (windows.length * counters.length),
            windows,
        };
    });
    return { scenario, seed, windowCount: sequence.length - 12, stock, results };
}
