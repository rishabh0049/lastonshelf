import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = new URL('../apps/web/out/', import.meta.url);
const root = fileURLToPath(out);
const paths = (await readdir(out, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => `/${relative(root, join(entry.parentPath, entry.name)).split(sep).join('/')}`)
    .sort();

const selected = paths.filter(
    (path) =>
        (path.startsWith('/_next/static/') && /\.(js|css|woff2|png)$/.test(path)) ||
        ['/', '/terminal/', '/replay/'].some((page) => path === `${page}index.html`) ||
        /^\/(manifest\.webmanifest|icon-(192|512)\.png)$/.test(path),
);
const build = createHash('sha256');
const hashes: Record<string, string[]> = {};
for (const path of paths.filter((item) => item.endsWith('.html'))) {
    const html = await readFile(new URL(`.${path}`, out), 'utf8');
    hashes[path] = [
        ...new Set(
            Array.from(html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g), (match) => match[1])
                .filter(Boolean)
                .map((script) => `'sha256-${createHash('sha256').update(script).digest('base64')}'`),
        ),
    ];
}
await writeFile(new URL('web-assets.json', out), JSON.stringify({ files: [...selected, '/sw.js'], hashes }));

for (const path of selected) {
    build.update(path);
    build.update(await readFile(new URL(`.${path}`, out)));
}
const assets = selected.map((path) => (path.endsWith('/index.html') ? path.slice(0, -'index.html'.length) : path));
if (!assets.includes('/terminal/')) throw new Error('The offline terminal route was missing from the export.');
await writeFile(
    new URL('sw.js', out),
    `
const cacheName = ${JSON.stringify(`lastonshelf-shell-${build.digest('hex').slice(0, 18)}`)};
const paths = new Set(${JSON.stringify(assets)});
self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(cacheName).then((cache) =>
            cache.addAll([...paths].map((path) => new Request(path, { cache: 'reload' }))),
        ),
    );
});
self.addEventListener('activate', (event) => {
    event.waitUntil(
        (async () => {
            const names = await caches.keys();
            await Promise.all(
                names.filter((name) => name.startsWith('lastonshelf-shell-') && name !== cacheName)
                    .map((name) => caches.delete(name)),
            );
            await self.clients.claim();
        })(),
    );
});
self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);
    if (event.request.method !== 'GET' || url.origin !== self.location.origin || !paths.has(url.pathname)) return;
    event.respondWith(
        caches.open(cacheName).then(async (cache) => (await cache.match(url.pathname)) || (await fetch(event.request))),
    );
});
`.trimStart(),
);
console.log(`Prepared ${assets.length} offline app shell assets.`);
