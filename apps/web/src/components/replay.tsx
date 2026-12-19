'use client';

import { useState } from 'react';
import type { CSSProperties } from 'react';
import { ArrowDownToLine, FlaskConical, Play, ShieldAlert, ShieldCheck } from 'lucide-react';
import { replayLastUnit, runReplay } from '@lastonshelf/simulator';
import { api, ApiError } from '../lib/http';
import { ActionButton, ErrorNotice, Shell } from './shell';

const titles = {
    equal: 'Equal allocation',
    historical: 'Historical mean',
    trailing: 'Trailing mean',
    exponential: 'Exponentially weighted',
};

function ForecastWindows({ result }: { result: Extract<ReturnType<typeof runReplay>, { windowCount: number }> }) {
    const [index, setIndex] = useState(0);
    const selected = result.results[0].windows[index];
    return (
        <section className="panel section-margin">
            <div className="panel-heading">
                <h2 className="panel-title">Demand by window</h2>
                <span className="pill">
                    Window {selected.window} · {selected.attempted} attempted units
                </span>
            </div>
            <label className="window-slider">
                Held-out window
                <input
                    type="range"
                    min="0"
                    max={result.windowCount - 1}
                    value={index}
                    style={
                        {
                            '--slider-progress': `${(index / Math.max(1, result.windowCount - 1)) * 100}%`,
                        } as CSSProperties
                    }
                    aria-valuetext={`Window ${selected.window}`}
                    onChange={(event) => setIndex(Number(event.target.value))}
                />
            </label>
            <div className="window-series">
                {result.results.map((series) => {
                    const row = series.windows[index];
                    return (
                        <div className="window-row" key={series.strategy}>
                            <strong>{titles[series.strategy]}</strong>
                            <div className="bar-track" aria-hidden="true">
                                <div
                                    className={`strategy-${series.strategy}`}
                                    style={{ width: `${row.attempted ? (row.accepted / row.attempted) * 100 : 0}%` }}
                                />
                            </div>
                            <small>
                                {row.accepted} accepted · {row.attempted - row.accepted} refused
                            </small>
                        </div>
                    );
                })}
            </div>
        </section>
    );
}

export function ReplayLab() {
    const [scenario, setScenario] = useState<'last-unit' | 'skew' | 'shift'>('last-unit');
    const [seed, setSeed] = useState('42');
    const [result, setResult] = useState<ReturnType<typeof runReplay>>(() => replayLastUnit(42));
    const [source, setSource] = useState('Browser run');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [method, setMethod] = useState<'escrow' | 'stale'>('escrow');

    const run = async () => {
        setError('');
        setBusy(true);
        try {
            try {
                const { storeId } = await api<{ storeId: string }>('/demo/workspace');
                setResult(await api(`/stores/${storeId}/replays`, { body: { scenario, seed: Number(seed) } }));
                setSource('Server worker run');
            } catch (failure) {
                if ((failure instanceof ApiError && failure.status === 401) || !navigator.onLine) {
                    setResult(runReplay(scenario, Number(seed)));
                    setSource('Browser run');
                } else throw failure;
            }
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'The replay failed.');
        } finally {
            setBusy(false);
        }
    };

    const download = () => {
        const blob = new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `lastonshelf-${result.scenario}-${result.seed}.json`;
        anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    };

    return (
        <Shell current="replay">
            <div className="page-heading">
                <div>
                    <h1>Replay lab</h1>
                    <p>Run the same offline demand against different inventory strategies.</p>
                </div>
                <button className="secondary" onClick={download}>
                    <ArrowDownToLine size={16} /> Export run
                </button>
            </div>
            <ErrorNotice message={error} />
            <section className="panel replay-config">
                <form
                    className="inline-form replay-controls"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void run();
                    }}
                >
                    <label className="grow">
                        Scenario
                        <select
                            value={scenario}
                            onChange={(event) => setScenario(event.target.value as typeof scenario)}
                        >
                            <option value="last-unit">Last unit · network outage</option>
                            <option value="skew">Skewed counter demand</option>
                            <option value="shift">Demand shifts between counters</option>
                        </select>
                    </label>
                    <label>
                        Seed
                        <input
                            required
                            type="number"
                            min="0"
                            max="4294967295"
                            value={seed}
                            onChange={(event) => setSeed(event.target.value)}
                        />
                    </label>
                    <ActionButton className="primary" loading={busy}>
                        <Play size={17} /> {busy ? 'Running…' : 'Run replay'}
                    </ActionButton>
                </form>
            </section>
            <div className="run-meta" role="status">
                {busy ?
                    <span className="spinner" aria-hidden="true" />
                :   <FlaskConical size={16} />}
                {busy ? 'Running scenario…' : `${source} · Seed ${result.seed}`}
            </div>
            <div className="replay-results" aria-busy={busy}>
                {'escrow' in result ?
                    <>
                        <div className="comparison">
                            {(
                                [
                                    ['stale', 'Cached stock', result.stale],
                                    ['escrow', 'Selling rights', result.escrow],
                                ] as const
                            ).map(([id, label, data]) => (
                                <section className={`panel comparison-card ${id}`} key={id}>
                                    <h2 className="panel-title">
                                        {id === 'escrow' ?
                                            <ShieldCheck size={20} />
                                        :   <ShieldAlert size={20} />}
                                        {label}
                                    </h2>
                                    <div className="comparison-highlight">
                                        <strong>{data.excess}</strong>
                                        <span>{data.excess === 1 ? 'excess unit' : 'excess units'}</span>
                                    </div>
                                    <div
                                        className="comparison-track"
                                        role="img"
                                        aria-label={`${data.accepted} accepted and ${data.refused} refused orders`}
                                    >
                                        <span className="comparison-accepted" style={{ flex: data.accepted }} />
                                        <span className="comparison-refused" style={{ flex: data.refused }} />
                                    </div>
                                    <div className="comparison-metrics">
                                        <div>
                                            <strong>{data.accepted}</strong>
                                            <small>Accepted</small>
                                        </div>
                                        <div>
                                            <strong>{data.refused}</strong>
                                            <small>Refused</small>
                                        </div>
                                    </div>
                                </section>
                            ))}
                        </div>
                        <section className="panel section-margin">
                            <div className="panel-heading">
                                <h2 className="panel-title">Event timeline</h2>
                                <div className="mini-actions segmented" role="group" aria-label="Timeline strategy">
                                    <button
                                        className="secondary"
                                        aria-pressed={method === 'escrow'}
                                        onClick={() => setMethod('escrow')}
                                    >
                                        Selling rights
                                    </button>
                                    <button
                                        className="secondary"
                                        aria-pressed={method === 'stale'}
                                        onClick={() => setMethod('stale')}
                                    >
                                        Cached stock
                                    </button>
                                </div>
                            </div>
                            <ol className="timeline">
                                {result[method].events.map((item, index) => (
                                    <li key={`${item.at}-${index}`}>
                                        <time>{item.at} ticks</time>
                                        <div>
                                            <strong>{item.counter}</strong>
                                            <small>{item.event}</small>
                                        </div>
                                        {item.decision && (
                                            <span
                                                className={`pill ${item.decision === 'accepted' ? 'good' : 'warning'}`}
                                            >
                                                {item.decision}
                                            </span>
                                        )}
                                    </li>
                                ))}
                            </ol>
                        </section>
                    </>
                :   <>
                        <section className="panel">
                            <div className="panel-heading">
                                <h2 className="panel-title">Allocation results</h2>
                                <span className="pill">
                                    {result.windowCount} held-out windows · {result.stock} rights per window
                                </span>
                            </div>
                            <div
                                className="table-scroll"
                                role="region"
                                aria-label="Allocation results table"
                                tabIndex={0}
                            >
                                <table>
                                    <thead>
                                        <tr>
                                            <th scope="col">Strategy</th>
                                            <th scope="col">Accepted</th>
                                            <th scope="col">Refused</th>
                                            <th scope="col">Unused rights</th>
                                            <th scope="col">Preventable refusals</th>
                                            <th scope="col">Excess units</th>
                                            <th scope="col">Forecast MAE</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {[...result.results]
                                            .sort((a, b) => b.accepted - a.accepted)
                                            .map((entry) => (
                                                <tr
                                                    key={entry.strategy}
                                                    className={
                                                        (
                                                            entry.accepted ===
                                                            Math.max(...result.results.map(({ accepted }) => accepted))
                                                        ) ?
                                                            'best-strategy'
                                                        :   undefined
                                                    }
                                                >
                                                    <th scope="row">{titles[entry.strategy]}</th>
                                                    <td>
                                                        <strong>{entry.accepted}</strong>
                                                    </td>
                                                    <td>{entry.refused}</td>
                                                    <td>{entry.unspent}</td>
                                                    <td>{entry.preventable}</td>
                                                    <td>{entry.oversold}</td>
                                                    <td>{entry.meanAbsoluteError.toFixed(2)}</td>
                                                </tr>
                                            ))}
                                    </tbody>
                                </table>
                            </div>
                            <p className="help">
                                Each forecast uses only demand from earlier windows. Preventable refusals use the best
                                one-item allocation a manager could make with advance knowledge of the actual demand.
                            </p>
                        </section>
                        <ForecastWindows key={`${result.scenario}-${result.seed}`} result={result} />
                    </>
                }
            </div>
        </Shell>
    );
}
