'use client';

import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
    ArrowRight,
    Archive,
    CircleCheck,
    Cloud,
    Coffee,
    Database,
    Droplet,
    Minus,
    Notebook,
    Package,
    Plus,
    ReceiptText,
    RefreshCw,
    ShoppingBag,
    ShieldCheck,
    WifiOff,
} from 'lucide-react';
import { DomainError } from '@lastonshelf/domain';
import type { Line } from '@lastonshelf/domain';
import { checkoutBlock, TerminalStorage } from '../lib/terminal-db';
import type { Receipt, TerminalState } from '../lib/terminal-db';
import { provision, startTerminalSync } from '../lib/terminal-sync';
import { ActionButton, ErrorNotice, LoadingScreen, Shell } from './shell';

const receiptState = { pending: 'Pending sync', confirmed: 'Confirmed', reconciliation: 'Needs reconciliation' };
const itemIcons = [Droplet, ShoppingBag, Notebook, Coffee, Archive];

export function Counter() {
    const [db, setDb] = useState<TerminalStorage>();
    const [state, setState] = useState<TerminalState>();
    const [wallets, setWallets] = useState<Line[]>([]);
    const [receipts, setReceipts] = useState<Receipt[]>([]);
    const [reconciliationRequired, setReconciliationRequired] = useState(false);
    const [cart, setCart] = useState<Record<string, string>>({});
    const [ticket, setTicket] = useState('');
    const [error, setError] = useState('');
    const [ready, setReady] = useState(false);
    const [pending, setPending] = useState(false);
    const [persistent, setPersistent] = useState<boolean>();
    const [shellReady, setShellReady] = useState(false);
    const [status, setStatus] = useState('Waiting for setup');
    const [recent, setRecent] = useState<Receipt>();
    const [basketVisible, setBasketVisible] = useState(false);
    const basketRef = useRef<HTMLElement>(null);
    const operation = useRef<{ key: string; id: string } | undefined>(undefined);
    const runner = useRef<ReturnType<typeof startTerminalSync> | undefined>(undefined);

    useEffect(() => {
        const storage = new TerminalStorage();
        let mounted = true;
        const subscription = storage.observe().subscribe({
            next(value) {
                if (!mounted) return;
                setDb(storage);
                setState(value.state);
                setWallets(value.wallets);
                setReceipts(value.receipts.sort((a, b) => (BigInt(a.deviceSeq) > BigInt(b.deviceSeq) ? -1 : 1)));
                setReconciliationRequired(value.reconciliationRequired);
                setReady(true);
            },
            error() {
                if (!mounted) return;
                setDb(undefined);
                setError('This browser could not open the local counter database. Check its site storage settings.');
                setReady(true);
            },
        });
        void navigator.storage
            ?.persisted()
            .then((durable) => {
                if (mounted) setPersistent(durable);
            })
            .catch(() => undefined);
        if ('serviceWorker' in navigator)
            void navigator.serviceWorker.ready.then(() => {
                if (mounted) setShellReady(true);
            });
        return () => {
            mounted = false;
            subscription.unsubscribe();
            storage.close();
        };
    }, []);

    const installId = state?.mode === 'ready' ? state.installId : undefined;
    const revoked = state?.mode === 'ready' && state.state === 'revoked';
    useEffect(() => {
        if (!db || !installId || revoked) return;
        const sync = startTerminalSync(db, setStatus);
        runner.current = sync;
        return () => {
            sync.stop();
            runner.current = undefined;
        };
    }, [db, installId, revoked]);

    useEffect(() => {
        if (!installId || !basketRef.current || !('IntersectionObserver' in window)) return;
        const observer = new IntersectionObserver(([entry]) => setBasketVisible(entry.intersectionRatio >= 0.6), {
            threshold: 0.6,
        });
        observer.observe(basketRef.current);
        return () => observer.disconnect();
    }, [installId]);

    const enroll = async (event: FormEvent) => {
        event.preventDefault();
        if (!db) return;
        setPending(true);
        setError('');
        try {
            await provision(db, state?.mode === 'provisioning' ? state.claim.ticket : ticket.trim());
            setTicket('');
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'Counter setup could not finish.');
        } finally {
            setPending(false);
        }
    };

    const lines = Object.entries(cart)
        .filter(([, quantity]) => Number(quantity) > 0)
        .map(([skuId, quantity]) => ({ skuId, quantity: Number(quantity) }));
    const total = lines.reduce((sum, line) => sum + line.quantity, 0);
    const checkout = async (event: FormEvent) => {
        event.preventDefault();
        if (!db || state?.mode !== 'ready') return;
        setPending(true);
        setError('');
        setRecent(undefined);
        const key = JSON.stringify(lines.map(({ skuId, quantity }) => [skuId, quantity]).sort());
        const id = operation.current?.key === key ? operation.current.id : crypto.randomUUID();
        operation.current = { key, id };
        try {
            setRecent(await db.checkout(id, lines));
            operation.current = undefined;
            setCart({});
            void runner.current?.run();
        } catch (failure) {
            if (failure instanceof DomainError) {
                const item = state.catalog.find(({ skuId }) => skuId === failure.skuId);
                setError(
                    item && failure.code === 'insufficient_rights' ?
                        `This counter can sell ${failure.available} more units of ${item.label} right now.`
                    :   failure.message,
                );
            } else setError('The checkout could not be saved in local storage. You can retry this basket.');
        } finally {
            setPending(false);
        }
    };

    if (!ready) return <LoadingScreen current="terminal" message="Opening the local counter…" />;
    if (state?.mode !== 'ready')
        return (
            <Shell current="terminal">
                <div className="page-heading">
                    <div>
                        <h1>Set up a counter</h1>
                        <p>Use a manager invitation to open a wallet on this browser profile.</p>
                    </div>
                </div>
                <ErrorNotice message={error} />
                <div className="setup-grid">
                    <section className="panel setup">
                        <h2 className="panel-title">
                            <Database size={19} /> Counter enrollment
                        </h2>
                        <form className="stack" onSubmit={(event) => void enroll(event)}>
                            {state?.mode === 'provisioning' ?
                                <p className="help">
                                    A setup request is saved on this device. Resume it to recover the result.
                                </p>
                            :   <label>
                                    Invite code
                                    <input
                                        required
                                        value={ticket}
                                        onChange={(event) => setTicket(event.target.value)}
                                        autoComplete="off"
                                        maxLength={80}
                                        placeholder="Paste the invite code"
                                    />
                                </label>
                            }
                            <ActionButton loading={pending} disabled={!db || pending} className="primary">
                                {state?.mode === 'provisioning' ? 'Resume setup' : 'Enroll counter'}{' '}
                                <ArrowRight size={17} />
                            </ActionButton>
                        </form>
                    </section>
                    <aside className="setup-guide">
                        <span className="setup-guide-icon">
                            <ShieldCheck size={30} strokeWidth={1.6} aria-hidden="true" />
                        </span>
                        <h2>Your counter gets its own wallet.</h2>
                        <p>
                            Ask the manager for an invite code and use a separate browser profile for each physical
                            counter. Once enrolled, this profile can accept orders from its assigned selling rights even
                            when the network is unavailable.
                        </p>
                        <a className="button secondary" href="/">
                            Open inventory <ArrowRight size={16} />
                        </a>
                    </aside>
                </div>
            </Shell>
        );

    const available = new Map(wallets.map(({ skuId, quantity }) => [skuId, quantity]));
    const pendingCount = receipts.filter(({ state: delivery }) => delivery === 'pending').length;
    const block = checkoutBlock(state, reconciliationRequired);
    const canSell = Boolean(db) && state.state === 'active' && !block;
    const syncing = status.startsWith('Syncing');
    const offline = status.startsWith('Offline');
    return (
        <Shell current="terminal">
            <div className="page-heading">
                <div>
                    <h1>{state.label}</h1>
                    <p>Build a basket and reserve units from this counter’s wallet.</p>
                </div>
                <ActionButton
                    className="secondary"
                    loading={syncing}
                    onClick={() => void runner.current?.run()}
                    disabled={revoked}
                >
                    {!syncing && <RefreshCw size={16} />} Sync now
                </ActionButton>
            </div>
            <div className={`status-bar ${offline || revoked ? 'status-warning' : ''}`}>
                <span className="status-line" role="status">
                    {syncing ?
                        <span className="spinner" aria-hidden="true" />
                    : offline ?
                        <WifiOff size={17} />
                    :   <Cloud size={17} />}{' '}
                    {revoked ? 'Counter revoked' : status}
                </span>
                <span>
                    {pendingCount} pending {pendingCount === 1 ? 'receipt' : 'receipts'}
                </span>
                <span className="shell-state">
                    {shellReady ?
                        <CircleCheck size={16} aria-hidden="true" />
                    :   <span className="spinner" aria-hidden="true" />}
                    {shellReady ? 'Offline shell ready' : 'Preparing the offline shell'}
                </span>
            </div>
            <ErrorNotice
                message={
                    block ||
                    (!db ? error : '') ||
                    (state.state === 'draining' ? 'This counter is draining. Existing receipts can still sync.' : '')
                }
            />
            <form onSubmit={(event) => void checkout(event)}>
                <div className="dashboard-grid counter-grid">
                    <section className="panel catalog-panel">
                        <h2 className="panel-title">
                            <Package size={19} /> Counter catalog
                        </h2>
                        <div className="product-list">
                            {state.catalog.map((item, index) => {
                                const ItemIcon = itemIcons[index % itemIcons.length];
                                const quantity = available.get(item.skuId) ?? 0;
                                return (
                                    <article key={item.skuId} className="product-row">
                                        <div className={`product-icon product-tone-${index % itemIcons.length}`}>
                                            <ItemIcon size={24} strokeWidth={1.7} aria-hidden="true" />
                                        </div>
                                        <div className="grow">
                                            <h3>{item.label}</h3>
                                            <small>{item.code}</small>
                                            <span className={`availability ${quantity ? 'available' : ''}`}>
                                                <span className="status-dot" aria-hidden="true" />
                                                {quantity} available here
                                            </span>
                                        </div>
                                        <div className="stepper">
                                            <button
                                                className="secondary icon-button"
                                                type="button"
                                                disabled={!canSell || Number(cart[item.skuId] ?? 0) <= 0}
                                                aria-label={`Remove ${item.label}`}
                                                onClick={() =>
                                                    setCart((current) => ({
                                                        ...current,
                                                        [item.skuId]: String(
                                                            Math.max(0, Number(current[item.skuId] ?? 0) - 1),
                                                        ),
                                                    }))
                                                }
                                            >
                                                <Minus size={16} />
                                            </button>
                                            <input
                                                type="number"
                                                min="0"
                                                max="1000000000"
                                                aria-label={`${item.label} quantity`}
                                                value={cart[item.skuId] ?? '0'}
                                                disabled={!canSell}
                                                onChange={(event) =>
                                                    setCart((current) => ({
                                                        ...current,
                                                        [item.skuId]: event.target.value,
                                                    }))
                                                }
                                            />
                                            <button
                                                className="secondary icon-button"
                                                type="button"
                                                disabled={!canSell}
                                                aria-label={`Add ${item.label}`}
                                                onClick={() =>
                                                    setCart((current) => ({
                                                        ...current,
                                                        [item.skuId]: String(
                                                            Math.min(
                                                                1_000_000_000,
                                                                Number(current[item.skuId] ?? 0) + 1,
                                                            ),
                                                        ),
                                                    }))
                                                }
                                            >
                                                <Plus size={16} />
                                            </button>
                                        </div>
                                    </article>
                                );
                            })}
                        </div>
                    </section>
                    <section className="panel basket-panel" id="basket" ref={basketRef} tabIndex={-1}>
                        <h2 className="panel-title">
                            <ReceiptText size={19} /> Current basket
                        </h2>
                        {lines.length ?
                            <ul className="list">
                                {lines.map((item) => (
                                    <li key={item.skuId}>
                                        <span>{state.catalog.find(({ skuId }) => skuId === item.skuId)?.label}</span>
                                        <strong>{item.quantity}</strong>
                                    </li>
                                ))}
                            </ul>
                        :   <div className="empty-state basket-empty">
                                <ShoppingBag size={31} strokeWidth={1.5} aria-hidden="true" />
                                <p>Add an item to get started.</p>
                            </div>
                        }
                        <div className="basket-total">
                            <span>Total units</span>
                            <strong>{total}</strong>
                        </div>
                        <ActionButton
                            className="primary full"
                            loading={pending}
                            disabled={!lines.length || !canSell || pending}
                        >
                            {pending ? 'Saving receipt…' : 'Accept order'} <ArrowRight size={16} />
                        </ActionButton>
                        <div className="checkout-feedback">
                            <ErrorNotice message={!db || block || state.state !== 'active' ? '' : error} />
                            {recent && (
                                <p className="notice success" role="status">
                                    <CircleCheck size={18} /> Receipt accepted · order {recent.deviceSeq}
                                </p>
                            )}
                        </div>
                    </section>
                </div>
            </form>
            {!!lines.length && !basketVisible && (
                <a className="mobile-basket-jump" href="#basket">
                    <span>
                        <ShoppingBag size={19} aria-hidden="true" /> {total} {total === 1 ? 'unit' : 'units'}
                    </span>
                    <span>
                        Review basket <ArrowRight size={16} aria-hidden="true" />
                    </span>
                </a>
            )}
            <section className="panel section-margin">
                <h2 className="panel-title">
                    <ReceiptText size={19} /> Local receipts
                </h2>
                {!receipts.length && (
                    <div className="empty-state receipts-empty">
                        <ReceiptText size={25} strokeWidth={1.6} aria-hidden="true" />
                        <p>Accepted orders will appear here.</p>
                    </div>
                )}
                <ul className="list">
                    {receipts.slice(0, 20).map((receipt) => (
                        <li key={receipt.operationId}>
                            <div className="grow">
                                <strong>Order {receipt.deviceSeq}</strong>
                                <small>
                                    {receipt.lines
                                        .map(
                                            (item) =>
                                                `${item.quantity} × ${state.catalog.find(({ skuId }) => skuId === item.skuId)?.label}`,
                                        )
                                        .join(', ')}{' '}
                                    · {new Date(receipt.occurredAt).toLocaleString()}
                                </small>
                                {receipt.problem && <small className="danger">{receipt.problem}</small>}
                            </div>
                            <span
                                className={`pill ${
                                    receipt.state === 'confirmed' ? 'good'
                                    : receipt.state === 'reconciliation' ? 'error-pill'
                                    : 'warning'
                                }`}
                            >
                                {receiptState[receipt.state]}
                            </span>
                        </li>
                    ))}
                </ul>
            </section>
            <section className="storage-info">
                <span>
                    <Database size={16} /> {persistent ? 'Persistent storage enabled' : 'Standard browser storage'}
                </span>
                {!persistent && (
                    <button
                        className="plain"
                        onClick={() => {
                            void navigator.storage
                                ?.persist()
                                .then(setPersistent)
                                .catch(() => setPersistent(false));
                        }}
                    >
                        Request persistent storage
                    </button>
                )}
                {state.lastSyncAt && <span>Last sync {new Date(state.lastSyncAt).toLocaleTimeString()}</span>}
            </section>
        </Shell>
    );
}
