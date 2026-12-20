import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const contentTypes = new Map([
    ['.html', 'text/html; charset=utf-8'],
    ['.js', 'text/javascript; charset=utf-8'],
    ['.css', 'text/css; charset=utf-8'],
    ['.png', 'image/png'],
    ['.woff2', 'font/woff2'],
    ['.webmanifest', 'application/manifest+json'],
    ['.txt', 'text/plain; charset=utf-8'],
]);

export async function exposeShell(app: FastifyInstance, root: string): Promise<void> {
    const { files, hashes } = JSON.parse(await readFile(join(root, 'web-assets.json'), 'utf8')) as {
        files: string[];
        hashes: Record<string, string[]>;
    };
    const publicAssets = new Map<string, { filename: string; type: string; policy?: string; cache: string }>();
    for (const file of files) {
        const type = contentTypes.get(extname(file));
        if (!type || !/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+$/.test(file))
            throw new Error('The static asset manifest contains an invalid path.');
        const policy =
            !file.endsWith('.html') ?
                undefined
            :   `default-src 'self'; script-src 'self' ${(hashes[file] ?? []).join(' ')}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; frame-src 'none'; worker-src 'self'; manifest-src 'self'; form-action 'self'`;
        const asset = {
            filename: join(root, file),
            type,
            policy,
            cache: file.startsWith('/_next/static/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        };
        publicAssets.set(file, asset);
        if (file.endsWith('/index.html')) publicAssets.set(file.slice(0, -'index.html'.length), asset);
    }
    const handler = (request: FastifyRequest, reply: FastifyReply) => {
        const path = request.url.split('?', 1)[0];
        const asset = publicAssets.get(path);
        if (!asset) {
            const canonical = `${path}/`;
            if (publicAssets.has(canonical)) return reply.redirect(canonical);
            return reply.callNotFound();
        }
        if (asset.policy) reply.header('content-security-policy', asset.policy);
        return reply.type(asset.type).header('cache-control', asset.cache).send(createReadStream(asset.filename));
    };
    app.get('/', handler);
    app.get('/*', handler);
}
