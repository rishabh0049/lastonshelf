'use client';

import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
    ArrowRight,
    Boxes,
    Check,
    CircleHelp,
    ClipboardCopy,
    FlaskConical,
    History,
    PackageCheck,
    Plus,
    RefreshCw,
    ShieldCheck,
    Sparkles,
    Store,
    Warehouse,
} from 'lucide-react';
import type { InvestigationResponse, Inventory, LedgerEvent, ManagerDashboard, RecentLedgerPage } from '@lastonshelf/protocol';
import { api, ApiError } from '../lib/http';
import { ActionButton, ErrorNotice, LoadingScreen, Shell } from './shell';

type Ticket = { enrollmentId: string; ticket: string; expiresAt: string };
type Historical = { asOfRevision: string; stock: Inventory['stock'] };
type Preview = {
    asOfRevision: string;
    skuId: string;
    strategy: string;
    input: 'synthetic-history';
    seed: number;
    grants: { enrollmentId: string; label: string; quantity: number }[];
};
const investigationFallback = {
    'not-configured':
        'GPT is not configured on this server. The recorded inventory facts are shown below. To ask GPT questions, run LastOnShelf locally with an API key.',
    busy: 'The investigator is busy. Recorded inventory facts are shown below. Try again shortly.',
    unavailable: 'The GPT provider could not respond. The recorded inventory facts are shown below.',
    invalid: 'The model response failed validation. The recorded inventory facts are shown below.',
    insufficient: 'The recorded facts cannot answer this question in the selected scope. Check the item and counter selections.',
};

const number = new Intl.NumberFormat('en-US');
const eventLabel: Record<string, string> = {
    opening: 'Opening stock recorded',
    invited: 'Invitation created',
    activated: 'Counter enrolled',
    grant: 'Selling rights allocated',
    sale: 'Receipt posted',
    reconciliation: 'Receipt needs reconciliation',
    draining: 'Counter draining',
    revoked: 'Counter revoked',
};

function Section({
    title,
    icon,
    children,
    id,
    className = '',
}: {
    title: string;
    icon?: ReactNode;
    children: ReactNode;
    id?: string;
    className?: string;
}) {
    return (
        <section className={`panel ${className}`} id={id}>
            <h2 className="panel-title">
                {icon}
                {title}
            </h2>
            {children}
        </section>
    );
}

function AllocationExample() {
    const [owner, setOwner] = useState('A');
    return (
        <div className="example-graphic">
            <div className="example-caption">
                <span>Example allocation</span>
                <span className="example-safety">
                    <ShieldCheck size={14} /> Stock protected
                </span>
            </div>
            <div className="example-stock">
                <span className="example-stock-icon">
                    <Boxes size={27} strokeWidth={1.7} />
                </span>
                <div>
                    <strong>Shared stock</strong>
                    <small>One unit to allocate</small>
                </div>
                <strong className="example-stock-value">1</strong>
            </div>
            <div className="example-connector" aria-hidden="true" />
            <div className="example-counters" role="group" aria-label="Preview the unit allocation">
                {['A', 'B', 'C'].map((letter) => (
                    <button
                        key={letter}
                        type="button"
                        className={owner === letter ? 'example-counter lead' : 'example-counter'}
                        aria-pressed={owner === letter}
                        onClick={() => setOwner(letter)}
                    >
                        <Store size={18} aria-hidden="true" />
                        <strong>Counter {letter}</strong>
                        <span className="example-rights">{owner === letter ? '1 right' : '0 rights'}</span>
                    </button>
                ))}
            </div>
            <p className="example-note" aria-live="polite">
                <Check size={16} aria-hidden="true" /> Counter {owner} can sell the last unit while offline.
            </p>
            <small className="example-hint">Select another counter to preview the allocation.</small>
        </div>
    );
}

function StockTable({ stock, label = 'Stock table' }: { stock: Inventory['stock']; label?: string }) {
    return (
        <div className="table-scroll" role="region" aria-label={label} tabIndex={0}>
            <table className="stock-table" role="table">
                <thead role="rowgroup">
                    <tr role="row">
                        <th scope="col">Item</th>
                        <th scope="col">Opening</th>
                        <th scope="col">Free</th>
                        <th scope="col">Outstanding</th>
                        <th scope="col">Posted</th>
                    </tr>
                </thead>
                <tbody role="rowgroup">
                    {stock.map((item) => (
                        <tr key={item.skuId} role="row">
                            <th scope="row">
                                <strong>{item.label}</strong>
                                <small>{item.code}</small>
                            </th>
                            <td role="cell">
                                <span className="mobile-cell-label" aria-hidden="true">
                                    Opening
                                </span>
                                {number.format(item.opening)}
                            </td>
                            <td role="cell" className="free-number">
                                <span className="mobile-cell-label" aria-hidden="true">
                                    Free
                                </span>
                                {number.format(item.unallocated)}
                            </td>
                            <td role="cell">
                                <span className="mobile-cell-label" aria-hidden="true">
                                    Outstanding
                                </span>
                                {number.format(item.outstanding)}
                            </td>
                            <td role="cell">
                                <span className="mobile-cell-label" aria-hidden="true">
                                    Posted
                                </span>
                                {number.format(item.posted)}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

export function Manager() {
    const [dashboard, setDashboard] = useState<ManagerDashboard>();
    const [loading, setLoading] = useState(true);
    const [canCreate, setCanCreate] = useState(false);
    const [pendingAction, setPendingAction] = useState<string>();
    const inFlight = useRef(false);
    const busy = pendingAction !== undefined;
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [chosen, setChosen] = useState<LedgerEvent>();
    const [invite, setInvite] = useState<Ticket>();
    const [label, setLabel] = useState('');
    const [sku, setSku] = useState('');
    const [counter, setCounter] = useState('');
    const [units, setUnits] = useState('1');
    const [revision, setRevision] = useState('1');
    const [historical, setHistorical] = useState<Historical>();
    const [forecastMode, setForecastMode] = useState('exponential');
    const [preview, setPreview] = useState<Preview>();
    const [question, setQuestion] = useState('Why might this item be unavailable at a counter?');
    const [investigationSku, setInvestigationSku] = useState('');
    const [investigationScope, setInvestigationScope] = useState('');
    const [investigation, setInvestigation] = useState<InvestigationResponse>();
    const selectedEvent = useRef<HTMLDivElement>(null);
    const mutationIds = useRef(new Map<string, string>());
    const snapshot = dashboard?.inventory;
    const ledger = dashboard?.ledger;

    const load = async (storeId: string) => {
        setDashboard(await api<ManagerDashboard>(`/stores/${storeId}/dashboard`));
    };

    const restoreWorkspace = async () => {
        setLoading(true);
        setCanCreate(false);
        setError('');
        try {
            let workspace: { storeId: string };
            try {
                workspace = await api<{ storeId: string }>('/demo/workspace');
            } catch (failure) {
                if (!(failure instanceof ApiError) || failure.status !== 401 || failure.code !== 'session_required')
                    throw failure;
                setCanCreate(true);
                return;
            }
            await load(workspace.storeId);
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'The workspace could not load.');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        void restoreWorkspace();
    }, []);

    useEffect(() => {
        if (chosen) selectedEvent.current?.focus();
    }, [chosen]);

    const root = snapshot ? `/stores/${snapshot.storeId}` : '';
    const active = snapshot?.enrollments.filter(({ status }) => status === 'active') ?? [];
    const selectedSku = snapshot?.stock.some(({ skuId }) => skuId === sku) ? sku : (snapshot?.stock[0]?.skuId ?? '');
    const selectedInvestigationSku =
        snapshot?.stock.some(({ skuId }) => skuId === investigationSku) ? investigationSku : selectedSku;
    const selectedCounter = active.some(({ id }) => id === counter) ? counter : (active[0]?.id ?? '');

    const action = async (key: string, run: () => Promise<void>) => {
        if (inFlight.current) return;
        inFlight.current = true;
        setPendingAction(key);
        setError('');
        setNotice('');
        try {
            await run();
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'The action could not finish.');
        } finally {
            inFlight.current = false;
            setPendingAction(undefined);
        }
    };

    const write = async <T,>(path: string, fields: object) => {
        const key = JSON.stringify([path, fields]);
        const sessionKey = `lastonshelf:pending:${key}`;
        let saved: string | null = null;
        try {
            saved = sessionStorage.getItem(sessionKey);
        } catch {
            /* Keep in-memory retries when storage is denied. */
        }
        const operationId = mutationIds.current.get(key) ?? saved ?? crypto.randomUUID();
        mutationIds.current.set(key, operationId);
        try {
            sessionStorage.setItem(sessionKey, operationId);
        } catch {
            /* The current page still holds the operation ID. */
        }
        const forget = () => {
            mutationIds.current.delete(key);
            try {
                sessionStorage.removeItem(sessionKey);
            } catch {
                /* Storage may be denied. */
            }
        };
        try {
            const response = await api<T>(path, { body: { operationId, ...fields } });
            forget();
            return response;
        } catch (failure) {
            if (failure instanceof ApiError && failure.status < 500 && failure.status !== 429) forget();
            throw failure;
        }
    };

    const create = (scenario: 'last-unit' | 'retail') =>
        action(scenario, async () => {
            const { storeId } = await api<{ storeId: string }>('/demo/workspaces', { body: { scenario } });
            setCanCreate(false);
            await load(storeId);
        });

    const issueInvite = (event: FormEvent) => {
        event.preventDefault();
        void action('invite', async () => {
            setInvite(await write<Ticket>(`${root}/enrollment-invites`, { label }));
            setLabel('');
            await load(snapshot!.storeId);
        });
    };

    const allocate = (event: FormEvent) => {
        event.preventDefault();
        void action('grant', async () => {
            await write(`${root}/grants`, {
                enrollmentId: selectedCounter,
                skuId: selectedSku,
                quantity: Number(units),
            });
            setNotice('Selling rights allocated. The counter will receive them on its next sync.');
            setPreview(undefined);
            await load(snapshot!.storeId);
        });
    };

    const applyAllocation = () => {
        if (!preview || !snapshot) return;
        const grants = preview.grants.filter(({ quantity }) => quantity > 0).map(({ enrollmentId, quantity }) => ({ enrollmentId, quantity }));
        void action('apply-allocation', async () => {
            try {
                const applied = await write<{ total: number }>(`${root}/allocation-approvals`, {
                    skuId: preview.skuId,
                    asOfRevision: preview.asOfRevision,
                    grants,
                });
                setNotice(`${number.format(applied.total)} selling rights allocated across ${grants.length} ${grants.length === 1 ? 'counter' : 'counters'}.`);
                setPreview(undefined);
                await load(snapshot.storeId);
            } catch (failure) {
                if (failure instanceof ApiError && failure.code === 'stale_allocation') {
                    setPreview(undefined);
                    await load(snapshot.storeId);
                }
                throw failure;
            }
        });
    };

    const pickEvent = (eventId: string) =>
        action(`event-${eventId}`, async () => setChosen(await api<LedgerEvent>(`${root}/ledger/events/${eventId}`)));

    if (loading) return <LoadingScreen current="manager" message="Loading inventory…" />;
    if (!snapshot && !canCreate)
        return (
            <Shell current="manager">
                <section className="panel recovery-panel">
                    <span className="recovery-icon">
                        <RefreshCw size={26} aria-hidden="true" />
                    </span>
                    <h1>Workspace unavailable</h1>
                    <ErrorNotice message={error} />
                    <button className="primary" disabled={busy} onClick={() => void restoreWorkspace()}>
                        Retry workspace
                    </button>
                </section>
            </Shell>
        );
    if (!snapshot)
        return (
            <Shell current="manager">
                <ErrorNotice message={error} />
                <section className="welcome">
                    <div>
                        <span className="eyebrow">
                            <ShieldCheck size={16} /> Offline inventory
                        </span>
                        <h1>
                            One item left.
                            <br /> Every counter counts.
                        </h1>
                        <p>
                            Give each counter its own selling rights. Keep taking orders through a network outage and
                            post every receipt once when the connection returns.
                        </p>
                        <div className="actions">
                            <ActionButton
                                className="primary"
                                disabled={busy}
                                loading={pendingAction === 'last-unit'}
                                onClick={() => void create('last-unit')}
                            >
                                Start single-unit demo <ArrowRight size={17} />
                            </ActionButton>
                            <a className="button secondary" href="/replay/">
                                Open replay lab
                            </a>
                        </div>
                    </div>
                    <AllocationExample />
                </section>
                <div className="starter-grid">
                    <section className="panel starter">
                        <span className="starter-icon">
                            <Warehouse size={24} />
                        </span>
                        <h2>Retail workspace</h2>
                        <p>
                            Try a five-item catalog with multi-item baskets, allocation previews and an investigation
                            history.
                        </p>
                        <ActionButton
                            className="secondary"
                            disabled={busy}
                            loading={pendingAction === 'retail'}
                            onClick={() => void create('retail')}
                        >
                            Start retail workspace <ArrowRight size={16} />
                        </ActionButton>
                    </section>
                    <section className="panel starter">
                        <span className="starter-icon replay-icon">
                            <FlaskConical size={24} />
                        </span>
                        <h2>Replay an outage</h2>
                        <p>
                            Compare cached stock with selling rights. Run four allocation strategies on the same demand.
                        </p>
                        <a className="button secondary" href="/replay/">
                            Run a seeded replay <ArrowRight size={16} />
                        </a>
                    </section>
                </div>
            </Shell>
        );

    const totals = snapshot.stock.reduce(
        (out, item) => ({
            free: out.free + item.unallocated,
            outstanding: out.outstanding + item.outstanding,
            posted: out.posted + item.posted,
        }),
        { free: 0, outstanding: 0, posted: 0 },
    );
    const metrics = [
        { title: 'Unallocated', value: totals.free, note: 'Available to grant', icon: Boxes, tone: 'blue' },
        { title: 'Outstanding', value: totals.outstanding, note: 'Reserved for counters', icon: Store, tone: 'amber' },
        {
            title: 'Posted sales',
            value: totals.posted,
            note: 'Units confirmed by the server',
            icon: PackageCheck,
            tone: 'green',
        },
    ];
    const opening = totals.free + totals.outstanding + totals.posted;

    return (
        <Shell current="manager">
            <div className="page-heading">
                <div>
                    <h1>Store inventory</h1>
                    <p>Track selling rights, counter activity and confirmed receipts.</p>
                </div>
                <ActionButton
                    className="secondary"
                    disabled={busy}
                    loading={pendingAction === 'refresh'}
                    onClick={() => void action('refresh', () => load(snapshot.storeId))}
                >
                    <RefreshCw size={16} /> Refresh
                </ActionButton>
            </div>
            <ErrorNotice message={error} />
            {notice && (
                <p className="notice success" role="status">
                    <Check size={19} aria-hidden="true" />
                    {notice}
                </p>
            )}
            <div className="metrics">
                {metrics.map(({ title, value, note, icon: Icon, tone }) => (
                    <div className={`metric metric-${tone}`} key={title}>
                        <div className="metric-heading">
                            <span>{title}</span>
                            <span className={`metric-icon ${tone}`}>
                                <Icon size={21} />
                            </span>
                        </div>
                        <strong>{number.format(value)}</strong>
                        <small>{note}</small>
                    </div>
                ))}
            </div>
            <nav className="section-nav" aria-label="Inventory sections">
                <a href="#stock">Stock</a>
                <a href="#allocation">Allocation</a>
                <a href="#counters">Counters</a>
                <a href="#forecast">Forecast</a>
                <a href="#ledger">Ledger</a>
                <a href="#investigation">Investigation</a>
            </nav>
            <div className="dashboard-grid manager-grid">
                <section className="panel stock-panel" id="stock">
                    <div className="panel-heading">
                        <h2 className="panel-title">
                            <Boxes size={19} /> Stock by item
                        </h2>
                        <span className="pill">Revision {snapshot.revision}</span>
                    </div>
                    <div className="stock-composition">
                        <div className="stock-composition-heading">
                            <span>Total opening stock</span>
                            <strong>{number.format(opening)} units</strong>
                        </div>
                        <div
                            className="stock-track"
                            role="img"
                            aria-label={`${totals.free} free, ${totals.outstanding} outstanding, ${totals.posted} posted`}
                        >
                            {metrics.map(({ title, value, tone }) => (
                                <span
                                    key={title}
                                    className={`segment-${tone}`}
                                    style={{ flexBasis: `${opening ? (value / opening) * 100 : 0}%` }}
                                />
                            ))}
                        </div>
                        <div className="stock-legend" aria-hidden="true">
                            {metrics.map(({ title, tone }) => (
                                <span key={title}>
                                    <i className={`segment-${tone}`} />
                                    {title}
                                </span>
                            ))}
                        </div>
                    </div>
                    <StockTable stock={snapshot.stock} />
                    <p className="help">Outstanding budgets can include receipts that counters accepted offline.</p>
                </section>
                <Section
                    title="Allocate selling rights"
                    icon={<ShieldCheck size={19} />}
                    id="allocation"
                    className="allocation-panel"
                >
                    <form className="stack" onSubmit={allocate}>
                        <label>
                            Item
                            <select
                                value={selectedSku}
                                disabled={busy}
                                onChange={(event) => {
                                    setSku(event.target.value);
                                    setPreview(undefined);
                                    if (!investigationSku) setInvestigation(undefined);
                                }}
                            >
                                {snapshot.stock.map(({ skuId, label, code }) => (
                                    <option key={skuId} value={skuId}>
                                        {label} · {code}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label>
                            Active counter
                            <select
                                value={selectedCounter}
                                onChange={(event) => setCounter(event.target.value)}
                                disabled={busy || !active.length}
                            >
                                {!active.length && <option value="">Enroll a counter first</option>}
                                {active.map(({ id, label }) => (
                                    <option key={id} value={id}>
                                        {label}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label>
                            Units
                            <input
                                id="grant-units"
                                type="number"
                                disabled={busy}
                                required
                                min="1"
                                max="1000000000"
                                value={units}
                                onChange={(event) => setUnits(event.target.value)}
                            />
                        </label>
                        <ActionButton
                            className="primary"
                            disabled={busy || !selectedCounter}
                            loading={pendingAction === 'grant'}
                        >
                            Grant rights <ArrowRight size={16} />
                        </ActionButton>
                    </form>
                </Section>
                <Section title="Counters" icon={<Store size={19} />} id="counters" className="counters-panel">
                    <form className="inline-form" onSubmit={issueInvite}>
                        <label className="grow">
                            Counter name
                            <input
                                required
                                maxLength={60}
                                disabled={busy}
                                placeholder="Counter A"
                                value={label}
                                onChange={(event) => setLabel(event.target.value)}
                            />
                        </label>
                        <ActionButton className="secondary" disabled={busy} loading={pendingAction === 'invite'}>
                            <Plus size={16} /> Create invite
                        </ActionButton>
                    </form>
                    {invite && (
                        <div className="invite">
                            <label>
                                Invite code
                                <input
                                    aria-label="Invite code"
                                    readOnly
                                    value={invite.ticket}
                                    onFocus={(event) => event.currentTarget.select()}
                                />
                            </label>
                            <ActionButton
                                className="secondary"
                                type="button"
                                disabled={busy}
                                loading={pendingAction === 'copy'}
                                onClick={() =>
                                    void action('copy', async () => {
                                        await navigator.clipboard.writeText(invite.ticket);
                                        setNotice('Invite code copied.');
                                    })
                                }
                            >
                                {notice === 'Invite code copied.' ?
                                    <Check size={16} />
                                :   <ClipboardCopy size={16} />}
                                {notice === 'Invite code copied.' ? 'Copied' : 'Copy'}
                            </ActionButton>
                            <p className="help">
                                Open the counter page in a separate browser profile. This code expires at{' '}
                                {new Date(invite.expiresAt).toLocaleTimeString()}.
                            </p>
                        </div>
                    )}
                    <ul className="list">
                        {snapshot.enrollments.map((device) => (
                            <li key={device.id}>
                                <div>
                                    <strong>{device.label}</strong>
                                    <small>
                                        {device.lastSyncAt ?
                                            `Last synced ${new Date(device.lastSyncAt).toLocaleString()}`
                                        :   'No successful sync reported'}
                                    </small>
                                </div>
                                <span className={`pill ${device.status === 'active' ? 'good' : ''}`}>
                                    {device.status}
                                </span>
                                {device.status === 'active' &&
                                    device.lastSyncAt &&
                                    Date.now() - Date.parse(device.lastSyncAt) > 45_000 && (
                                        <span className="pill warning">Stale contact</span>
                                    )}
                                {(device.status === 'active' ||
                                    device.status === 'draining' ||
                                    device.status === 'invited') && (
                                    <div className="mini-actions">
                                        {device.status === 'active' && (
                                            <ActionButton
                                                className="plain"
                                                disabled={busy}
                                                loading={pendingAction === `drain-${device.id}`}
                                                onClick={() =>
                                                    void action(`drain-${device.id}`, async () => {
                                                        await write(`${root}/enrollments/${device.id}/state`, {
                                                            state: 'draining',
                                                        });
                                                        await load(snapshot.storeId);
                                                    })
                                                }
                                            >
                                                Drain
                                            </ActionButton>
                                        )}
                                        <ActionButton
                                            className="plain danger"
                                            disabled={busy}
                                            loading={pendingAction === `revoke-${device.id}`}
                                            onClick={() =>
                                                void action(`revoke-${device.id}`, async () => {
                                                    await write(`${root}/enrollments/${device.id}/state`, {
                                                        state: 'revoked',
                                                    });
                                                    await load(snapshot.storeId);
                                                })
                                            }
                                        >
                                            Revoke
                                        </ActionButton>
                                    </div>
                                )}
                            </li>
                        ))}
                    </ul>
                    {!snapshot.enrollments.length && (
                        <div className="empty-state">
                            <Store size={24} aria-hidden="true" />
                            <p>Create an invite to enroll the first counter.</p>
                        </div>
                    )}
                    {!!snapshot.budgets.length && (
                        <details>
                            <summary>Budgets by counter</summary>
                            <ul className="list">
                                {snapshot.budgets.map((budget) => (
                                    <li key={`${budget.enrollmentId}-${budget.skuId}`}>
                                        <span>
                                            {snapshot.enrollments.find(({ id }) => id === budget.enrollmentId)?.label} ·{' '}
                                            {snapshot.stock.find(({ skuId }) => skuId === budget.skuId)?.label}
                                        </span>
                                        <strong>{budget.outstanding}</strong>
                                    </li>
                                ))}
                            </ul>
                        </details>
                    )}
                </Section>
                <Section
                    title="Allocation forecast"
                    icon={<Sparkles size={19} />}
                    id="forecast"
                    className="forecast-panel"
                >
                    <p className="help">Preview how free units could be split using synthetic demand history.</p>
                    <form
                        className="stack"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void action('forecast', async () =>
                                setPreview(
                                    await api(`${root}/allocation-preview`, {
                                        body: { skuId: selectedSku, strategy: forecastMode },
                                    }),
                                ),
                            );
                        }}
                    >
                        <label>
                            Forecast item
                            <select
                                value={selectedSku}
                                disabled={busy}
                                onChange={(event) => {
                                    setSku(event.target.value);
                                    setPreview(undefined);
                                    if (!investigationSku) setInvestigation(undefined);
                                }}
                            >
                                {snapshot.stock.map(({ skuId, label }) => (
                                    <option key={skuId} value={skuId}>
                                        {label}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label>
                            Strategy
                            <select
                                value={forecastMode}
                                disabled={busy}
                                onChange={(event) => {
                                    setForecastMode(event.target.value);
                                    setPreview(undefined);
                                }}
                            >
                                <option value="exponential">Exponentially weighted</option>
                                <option value="trailing">Trailing mean</option>
                                <option value="historical">Historical mean</option>
                                <option value="equal">Equal allocation</option>
                            </select>
                        </label>
                        <ActionButton
                            className="secondary"
                            disabled={busy || !active.length}
                            loading={pendingAction === 'forecast'}
                        >
                            Preview allocation
                        </ActionButton>
                    </form>
                    {preview && (
                        <div className="inner-result">
                            <small>Synthetic demand · Seed {preview.seed} · Revision {preview.asOfRevision}</small>
                            <ul className="list">
                                {preview.grants.map((grant) => (
                                    <li key={grant.enrollmentId}>
                                        <span>{grant.label}</span>
                                        <strong>{grant.quantity}</strong>
                                        <button
                                            className="plain"
                                            disabled={busy || !grant.quantity || preview.asOfRevision !== snapshot.revision}
                                            onClick={() => {
                                                setUnits(String(grant.quantity));
                                                setCounter(grant.enrollmentId);
                                                document.getElementById('grant-units')?.focus();
                                            }}
                                        >
                                            Use in grant form
                                        </button>
                                    </li>
                                ))}
                            </ul>
                            {preview.asOfRevision !== snapshot.revision && <p className="help">Inventory changed. Generate a fresh forecast to allocate rights.</p>}
                            <ActionButton className="primary full" type="button" loading={pendingAction === 'apply-allocation'} disabled={busy || preview.asOfRevision !== snapshot.revision || !preview.grants.some(({ quantity }) => quantity > 0)} onClick={applyAllocation}>
                                Approve and allocate all <ArrowRight size={16} />
                            </ActionButton>
                        </div>
                    )}
                </Section>
                <Section title="Inventory ledger" icon={<History size={19} />} id="ledger" className="ledger-panel">
                    <ul className="list ledger">
                        {ledger?.events.map((item) => (
                            <li key={item.eventId}>
                                <span className="pill">{item.revision}</span>
                                <div>
                                    <strong>{eventLabel[item.kind] ?? item.kind}</strong>
                                    <small>{new Date(item.recordedAt).toLocaleString()}</small>
                                </div>
                                <ActionButton
                                    className="plain"
                                    disabled={busy}
                                    loading={pendingAction === `event-${item.eventId}`}
                                    onClick={() => void pickEvent(item.eventId)}
                                >
                                    Open event
                                </ActionButton>
                            </li>
                        ))}
                    </ul>
                    {ledger?.nextBefore && (
                        <ActionButton
                            className="secondary"
                            disabled={busy}
                            loading={pendingAction === 'older'}
                            onClick={() =>
                                void action('older', async () => {
                                    const older = await api<RecentLedgerPage>(
                                        `${root}/ledger/recent?before=${ledger.nextBefore}&through=${ledger.through}`,
                                    );
                                    setDashboard((current) =>
                                        current && current.ledger === ledger ?
                                            {
                                                ...current,
                                                ledger: { ...older, events: [...ledger.events, ...older.events] },
                                            }
                                        :   current,
                                    );
                                })
                            }
                        >
                            Load older events
                        </ActionButton>
                    )}
                    {chosen && (
                        <div
                            ref={selectedEvent}
                            tabIndex={-1}
                            className="inner-result selected-event"
                            role="region"
                            aria-label="Selected ledger event"
                        >
                            <div className="panel-heading">
                                <strong>
                                    Revision {chosen.revision} · {eventLabel[chosen.kind]}
                                </strong>
                                <button className="plain" onClick={() => setChosen(undefined)}>
                                    Close
                                </button>
                            </div>
                            <code className="wrap">{chosen.eventId}</code>
                            <details>
                                <summary>Event data</summary>
                                <pre>{JSON.stringify(chosen.payload, null, 2)}</pre>
                            </details>
                        </div>
                    )}
                    <form
                        className="inline-form history-form"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void action('history', async () =>
                                setHistorical(
                                    await api(`${root}/inventory/history?at=${encodeURIComponent(revision)}`),
                                ),
                            );
                        }}
                    >
                        <label className="grow">
                            Historical revision
                            <input
                                required
                                inputMode="numeric"
                                disabled={busy}
                                pattern="[0-9]+"
                                value={revision}
                                onChange={(event) => setRevision(event.target.value)}
                            />
                        </label>
                        <ActionButton className="secondary" disabled={busy} loading={pendingAction === 'history'}>
                            Reconstruct
                        </ActionButton>
                    </form>
                    {historical && (
                        <div className="inner-result">
                            <p>Stock as recorded at revision {historical.asOfRevision}</p>
                            {historical.stock.length ?
                                <StockTable stock={historical.stock} label="Historical stock table" />
                            :   <p>Inventory had yet to open.</p>}
                        </div>
                    )}
                </Section>
                <Section
                    title="Inventory investigation"
                    icon={<CircleHelp size={19} />}
                    id="investigation"
                    className="investigation-panel"
                >
                    <div className="investigator-mode">
                        {dashboard?.investigationModel ? (
                            <><span className="pill good"><Sparkles size={14} /> Model configured</span><small>{dashboard.investigationModel.model} · {dashboard.investigationModel.provider}</small></>
                        ) : (
                            <><span className="pill warning">Local evidence mode</span><p className="help">Live GPT questions need a local copy of this repository and a server-side API key. This instance can still inspect the recorded inventory. See the README AI section for the local setup.</p></>
                        )}
                    </div>
                    <form
                        className="stack"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void action('investigation', async () =>
                                setInvestigation(
                                    await api(`${root}/investigations`, {
                                        body: {
                                            question,
                                            skuId: selectedInvestigationSku,
                                            ...(investigationScope ? { enrollmentId: investigationScope } : {}),
                                        },
                                        timeoutMs: 50_000,
                                    }),
                                ),
                            );
                        }}
                    >
                        <label>
                            Investigation item
                            <select
                                value={selectedInvestigationSku}
                                disabled={busy}
                                onChange={(event) => {
                                    setInvestigationSku(event.target.value);
                                    setInvestigation(undefined);
                                }}
                            >
                                {snapshot.stock.map(({ skuId, label }) => (
                                    <option key={skuId} value={skuId}>
                                        {label}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label>
                            Counter scope
                            <select
                                value={investigationScope}
                                disabled={busy}
                                onChange={(event) => {
                                    setInvestigationScope(event.target.value);
                                    setInvestigation(undefined);
                                }}
                            >
                                <option value="">Entire store</option>
                                {snapshot.enrollments.map(({ id, label }) => (
                                    <option key={id} value={id}>
                                        {label}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label>
                            Question
                            <textarea
                                required
                                maxLength={300}
                                rows={3}
                                value={question}
                                disabled={busy || !dashboard?.investigationModel}
                                onChange={(event) => {
                                    setQuestion(event.target.value);
                                    setInvestigation(undefined);
                                }}
                            />
                        </label>
                        <ActionButton className="primary" disabled={busy} loading={pendingAction === 'investigation'}>
                            <Sparkles size={16} /> Investigate
                        </ActionButton>
                    </form>
                    {investigation && (
                        <div className="inner-result" aria-live="polite">
                            <span className="pill good">
                                <Check size={14} />{' '}
                                {investigation.source === 'model' ? 'AI-assisted' : 'Verified facts'} · Rev{' '}
                                {investigation.asOfRevision}
                            </span>
                            <h3>{investigation.heading}</h3>
                            {investigation.source === 'model' ? (
                                <div className="investigator-answer">
                                    <p className="assistant-question">{question}</p>
                                    <p className="assistant-response">{investigation.answer}</p>
                                    <small>{investigation.model.model} selected evidence · Answer rendered by LastOnShelf</small>
                                </div>
                            ) : <p className="help">{investigationFallback[investigation.reason]}</p>}
                            <h3>Recorded evidence</h3>
                            <ul className="fact-list">
                                {investigation.facts.map((fact) => (
                                    <li key={fact.id}>
                                        {fact.text}
                                        {fact.eventId && (
                                            <ActionButton
                                                className="plain"
                                                disabled={busy}
                                                loading={pendingAction === `event-${fact.eventId}`}
                                                onClick={() => void pickEvent(fact.eventId!)}
                                            >
                                                Event {fact.revision}
                                            </ActionButton>
                                        )}
                                    </li>
                                ))}
                            </ul>
                            <p className="help">{investigation.uncertainty}</p>
                        </div>
                    )}
                </Section>
            </div>
        </Shell>
    );
}
