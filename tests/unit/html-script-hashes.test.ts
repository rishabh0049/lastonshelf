import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { inlineScriptHashes } from '../../scripts/html-script-hashes.ts';

const hash = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

describe('CSP script hashes', () => {
    it('uses browser HTML parsing rather than matching script-like text', () => {
        expect(inlineScriptHashes(`
            <!-- <script>not a script</script> -->
            <scripture>not a script</scripture>
            <SCRIPT data-description="a > b">first();</SCRIPT>
            <script src="/bundle.js">unused();</script>
            <script>second();</script>
            <script>first();</script>
        `)).toEqual([hash('first();'), hash('second();')]);
    });

    it('uses browser-normalized newlines when generating hashes', () => {
        expect(inlineScriptHashes('<script>first();\r\nsecond();</script>')).toEqual([hash('first();\nsecond();')]);
    });
});
