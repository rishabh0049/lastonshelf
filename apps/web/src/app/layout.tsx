import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import localFont from 'next/font/local';
import './style.css';

const instrument = localFont({
    src: './fonts/instrument-sans-latin.woff2',
    variable: '--font-instrument',
    weight: '400 700',
    display: 'swap',
});

export const metadata: Metadata = {
    title: { default: 'LastOnShelf', template: '%s | LastOnShelf' },
    description: 'Offline inventory and an audit trail for shared retail stock.',
    manifest: '/manifest.webmanifest',
    icons: { icon: '/icon-192.png', apple: '/icon-192.png' },
};
export const viewport: Viewport = { themeColor: '#f6f6f1' };

export default function Layout({ children }: { children: ReactNode }) {
    return (
        <html lang="en" className={instrument.variable}>
            <body>
                <a className="skip-link" href="#content">
                    Skip to content
                </a>
                {children}
            </body>
        </html>
    );
}
