import { createHash } from 'node:crypto';
import { defaultTreeAdapter, parse } from 'parse5';
import type { DefaultTreeAdapterTypes } from 'parse5';

/** Hash the inline script text as an HTML browser parses it, including case and newline normalization. */
export function inlineScriptHashes(html: string): string[] {
    const pending: DefaultTreeAdapterTypes.Node[] = [parse(html)];
    const hashes = new Set<string>();
    while (pending.length) {
        const node = pending.pop()!;
        if (defaultTreeAdapter.isElementNode(node) && node.tagName === 'script') {
            if (node.attrs.some(({ name }) => name === 'src')) continue;
            const text = node.childNodes.map((child) => defaultTreeAdapter.isTextNode(child) ? child.value : '').join('');
            if (text) hashes.add(`'sha256-${createHash('sha256').update(text).digest('base64')}'`);
        } else if ('childNodes' in node) {
            pending.push(...node.childNodes.toReversed());
        }
    }
    return [...hashes];
}
