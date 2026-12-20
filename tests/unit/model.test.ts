import { afterEach, describe, expect, it, vi } from 'vitest';
import { modelInvestigator, type InvestigationModel } from '../../apps/api/src/investigation.ts';

const input: Parameters<InvestigationModel['generate']>[0] = {
    question: 'Why do rights remain reserved?',
    facts: [{ id: 'stock', text: 'Cloud stock fact.' }],
    options: [{ id: 'stock', useFor: 'Stock quantities', factIds: ['stock'] }],
    uncertainty: 'Unuploaded receipts are unknown.',
};
const modelChoice = { optionId: 'stock' };

afterEach(() => vi.unstubAllGlobals());

describe('model transport contracts', () => {
    it('sends only scoped evidence to GPT with a strict selection schema and finite request limits', async () => {
        const mock = vi.fn(async (url: URL, options: RequestInit) => {
            expect(url.href).toBe('https://api.openai.com/v1/chat/completions');
            expect(new Headers(options.headers).get('authorization')).toBe('Bearer fixture-key');
            expect(options.redirect).toBe('error');
            expect(options.signal).toBeInstanceOf(AbortSignal);
            const body = JSON.parse(String(options.body));
            expect(body).toMatchObject({
                model: 'gpt-5.4-mini',
                store: false,
                max_completion_tokens: 1200,
                response_format: {
                    type: 'json_schema',
                    json_schema: {
                        strict: true,
                        schema: {
                            additionalProperties: false,
                            required: ['optionId'],
                            properties: { optionId: { enum: ['stock', 'insufficient'] } },
                        },
                    },
                },
            });
            expect(JSON.parse(body.messages[1].content)).toEqual(input);
            return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(modelChoice) } }] });
        });
        vi.stubGlobal('fetch', mock);
        const model = modelInvestigator({ OPENAI_API_KEY: 'fixture-key' });
        await expect(model?.generate(input)).resolves.toEqual(modelChoice);
    });

    it('prefers Groq with a Groq key and never sends the OpenAI key or auto-fails over', async () => {
        const mock = vi.fn(async (url: URL, options: RequestInit) => {
            expect(url.href).toBe('https://api.groq.com/openai/v1/chat/completions');
            expect(new Headers(options.headers).get('authorization')).toBe('Bearer fixture-groq');
            const body = JSON.parse(String(options.body));
            expect(body).toMatchObject({
                model: 'openai/gpt-oss-20b',
                reasoning_effort: 'low',
                include_reasoning: false,
                response_format: { type: 'json_schema', json_schema: { strict: true } },
            });
            expect(body).not.toHaveProperty('store');
            expect(JSON.parse(body.messages[1].content)).toEqual(input);
            return new Response('Synthetic rate limit', { status: 429 });
        });
        vi.stubGlobal('fetch', mock);
        const credentials = { GROQ_API_KEY: 'fixture-groq', OPENAI_API_KEY: 'fixture-openai' };
        const model = modelInvestigator(credentials);
        expect(model?.provider).toBe('groq');
        await expect(model?.generate(input)).rejects.toMatchObject({ provider: 'groq', status: 429 });
        expect(mock).toHaveBeenCalledTimes(1);
        expect(modelInvestigator({ ...credentials, AI_PROVIDER: 'openai' })?.provider).toBe('openai');
        expect(modelInvestigator({ AI_PROVIDER: 'groq', OPENAI_API_KEY: 'fixture-openai' })).toBeUndefined();
        expect(modelInvestigator({ ...credentials, AI_PROVIDER: 'groq', AI_MODEL: 'some-other-model' })).toBeUndefined();
    });

    it('requires a key and GPT model and distinguishes unusable selections from provider failure', async () => {
        expect(modelInvestigator({ AI_MODEL: 'gpt-4.1-mini' })).toBeUndefined();
        expect(modelInvestigator({ AI_MODEL: 'other-model', OPENAI_API_KEY: 'fixture-key' })).toBeUndefined();
        expect(modelInvestigator({ AI_PROVIDER: 'ollama', OPENAI_API_KEY: 'fixture-key' })).toBeUndefined();
        const mock = vi.fn()
            .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'invalid JSON' } }] }))
            .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: 'length', message: { content: JSON.stringify(modelChoice) } }] }))
            .mockResolvedValueOnce(new Response(null, { status: 429 }));
        vi.stubGlobal('fetch', mock);
        const model = modelInvestigator({ AI_MODEL: 'gpt-4.1-mini', OPENAI_API_KEY: 'fixture-key' });
        await expect(model?.generate(input)).resolves.toBeNull();
        await expect(model?.generate(input)).resolves.toBeNull();
        await expect(model?.generate(input)).rejects.toThrow('HTTP 429');
    });

    it('never configures a model in public demo mode even when credentials are present', () => {
        expect(modelInvestigator({ LASTONSHELF_PUBLIC_DEMO: '1', AI_PROVIDER: 'groq', GROQ_API_KEY: 'fixture-key' })).toBeUndefined();
        expect(modelInvestigator({ LASTONSHELF_PUBLIC_DEMO: '1', AI_PROVIDER: 'openai', OPENAI_API_KEY: 'fixture-key' })).toBeUndefined();
    });

    it('uses a fixed provider origin, refuses redirects and rejects oversized provider responses', async () => {
        const fetch = vi.fn(async (url: URL, options: RequestInit) => {
            expect(url.href).toBe('https://api.groq.com/openai/v1/chat/completions');
            expect(options.redirect).toBe('error');
            return new Response('x'.repeat(64_001));
        });
        vi.stubGlobal('fetch', fetch);
        const model = modelInvestigator({ GROQ_API_KEY: 'fixture-groq' });
        await expect(model?.generate(input)).rejects.toThrow('Model response exceeds the limit');
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});
