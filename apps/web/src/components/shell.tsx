'use client';

import { useEffect, useState } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { AlertCircle, ArrowUpRight, Boxes, FlaskConical, LayoutDashboard, ShieldCheck, Store } from 'lucide-react';

const destinations = [
    { id: 'manager', name: 'Inventory', href: '/', icon: LayoutDashboard },
    { id: 'terminal', name: 'Counter', href: '/terminal/', icon: Store },
    { id: 'replay', name: 'Replay lab', href: '/replay/', icon: FlaskConical },
] as const;
const connectionLabels = {
    checking: 'Checking server',
    reachable: 'Server reachable',
    unreachable: 'Server unreachable',
    offline: 'Browser offline',
};

export function Shell({ current, children }: { current: (typeof destinations)[number]['id']; children: ReactNode }) {
    const [connection, setConnection] = useState<keyof typeof connectionLabels>('checking');

    useEffect(() => {
        if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
        let active: AbortController | undefined;
        const check = async () => {
            active?.abort();
            active = undefined;
            if (!navigator.onLine) {
                setConnection('offline');
                return;
            }
            const controller = new AbortController();
            active = controller;
            try {
                const result = await fetch('/healthz', {
                    cache: 'no-store',
                    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
                });
                if (active === controller) setConnection(result.ok ? 'reachable' : 'unreachable');
            } catch {
                if (active === controller) setConnection('unreachable');
            }
        };
        const updateConnection = () => void check();
        const onVisible = () => {
            if (document.visibilityState === 'visible') updateConnection();
        };
        updateConnection();
        window.addEventListener('online', updateConnection);
        window.addEventListener('offline', updateConnection);
        window.addEventListener('focus', onVisible);
        document.addEventListener('visibilitychange', onVisible);
        const timer = setInterval(onVisible, 15_000);
        return () => {
            active?.abort();
            active = undefined;
            clearInterval(timer);
            window.removeEventListener('online', updateConnection);
            window.removeEventListener('offline', updateConnection);
            window.removeEventListener('focus', onVisible);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, []);

    return (
        <div className="app-shell">
            <aside className="rail">
                <a className="brand" href="/" aria-label="LastOnShelf home">
                    <span className="brand-icon" aria-hidden="true">
                        <Boxes size={24} strokeWidth={1.8} />
                    </span>
                    <span>
                        LastOnShelf<small>Inventory operations</small>
                    </span>
                </a>
                <nav aria-label="Main navigation">
                    {destinations.map(({ id, name, href, icon: Icon }) => (
                        <a key={id} href={href} aria-current={id === current ? 'page' : undefined}>
                            <Icon size={18} aria-hidden="true" />
                            {name}
                        </a>
                    ))}
                </nav>
                <div className="rail-footer">
                    <ShieldCheck size={18} aria-hidden="true" />
                    <span>Offline-first inventory</span>
                </div>
            </aside>
            <div className="main-shell">
                <header className="topbar">
                    <span className="breadcrumb">{destinations.find(({ id }) => id === current)?.name}</span>
                    <div className="topbar-actions">
                        <span className={`network-indicator ${connection === 'reachable' ? 'online' : connection === 'checking' ? '' : 'offline'}`} role="status">
                            <span className="status-dot" aria-hidden="true" />
                            {connectionLabels[connection]}
                        </span>
                        {current === 'manager' && (
                            <a
                                className="button secondary topbar-link"
                                href="/terminal/"
                                target="_blank"
                                rel="noreferrer"
                            >
                                Open counter <ArrowUpRight size={15} aria-hidden="true" />
                            </a>
                        )}
                    </div>
                </header>
                <main id="content" className="content">
                    {children}
                </main>
            </div>
        </div>
    );
}

export function ErrorNotice({ message }: { message: string }) {
    return message ?
            <p role="alert" className="notice error">
                <AlertCircle size={19} aria-hidden="true" />
                {message}
            </p>
        :   null;
}

export function ActionButton({
    loading = false,
    children,
    disabled,
    ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { loading?: boolean }) {
    return (
        <button {...props} disabled={disabled || loading} aria-busy={loading || undefined}>
            {loading && <span className="spinner" aria-hidden="true" />}
            {children}
        </button>
    );
}

export function LoadingScreen({ current, message }: { current: 'manager' | 'terminal'; message: string }) {
    return (
        <Shell current={current}>
            <div className="skeleton-screen" role="status" aria-label={message}>
                <div className="skeleton-heading" aria-hidden="true">
                    <span className="skeleton skeleton-title" />
                    <span className="skeleton skeleton-subtitle" />
                </div>
                {current === 'manager' && (
                    <div className="metrics" aria-hidden="true">
                        {[0, 1, 2].map((index) => (
                            <div className="metric skeleton-metric" key={index}>
                                <span className="skeleton skeleton-label" />
                                <span className="skeleton skeleton-value" />
                                <span className="skeleton skeleton-subtitle" />
                            </div>
                        ))}
                    </div>
                )}
                <div className="dashboard-grid" aria-hidden="true">
                    {[0, 1].map((index) => (
                        <div className="panel skeleton-panel" key={index}>
                            <span className="skeleton skeleton-label" />
                            {[0, 1, 2].map((row) => (
                                <span className="skeleton skeleton-row" key={row} />
                            ))}
                        </div>
                    ))}
                </div>
            </div>
        </Shell>
    );
}
