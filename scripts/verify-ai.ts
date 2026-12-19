import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApp } from '../apps/api/src/app.ts';
import { connect, runMigrations } from '../apps/api/src/database.ts';
import { InvestigationProviderError, modelInvestigator } from '../apps/api/src/investigation.ts';
import type { InvestigationResponse, Inventory, LedgerEvent } from '@lastonshelf/protocol';

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('Use scripts/with-postgres.ts to start an isolated database.');
const model = modelInvestigator(process.env);
if (!model) throw new Error('Set GROQ_API_KEY for GPT-OSS on Groq, or configure OpenAI. See .env.example.');
const origin = 'http://localhost:3000';
const { pool, db } = connect(url);
await runMigrations(pool);
let providerError: InvestigationProviderError | undefined;
const app = await createApp({
    db,
    secret: 'live-ai-synthetic-test-secret-at-least-32-characters',
    origin,
    rateLimits: false,
    investigationModel: {
        ...model,
        async generate(input) {
            try {
                return await model.generate(input);
            } catch (error) {
                if (error instanceof InvestigationProviderError) providerError = error;
                throw error;
            }
        },
    },
});
const post = (path: string, data: object, cookie?: string, installId?: string) =>
    app.inject({
        method: 'POST',
        url: `/api/v1${path}`,
        headers: { origin, ...(cookie ? { cookie } : {}), ...(installId ? { 'x-lastonshelf-install': installId } : {}) },
        payload: data,
    });
const get = (path: string, cookie: string) => app.inject({ method: 'GET', url: `/api/v1${path}`, headers: { origin, cookie } });
function cookie(response: Awaited<ReturnType<typeof post>>) {
    const value = response.headers['set-cookie'];
    return (Array.isArray(value) ? value[0] : String(value)).split(';')[0];
}

try {
    const created = await post('/demo/workspaces', { scenario: 'last-unit' });
    assert.equal(created.statusCode, 201);
    const manager = cookie(created);
    const root = `/stores/${created.json<{ storeId: string }>().storeId}`;
    const { stock } = (await get(`${root}/inventory`, manager)).json<Inventory>();
    const skuId = stock[0].skuId;
    const enroll = async (label: string) => {
        const invite = await post(`${root}/enrollment-invites`, { operationId: randomUUID(), label }, manager);
        assert.equal(invite.statusCode, 201);
        const { ticket } = invite.json<{ ticket: string }>();
        const session = await post('/terminal/session', {});
        const credentials = cookie(session);
        const installId = randomUUID();
        const claimed = await post('/terminal/claim', { ticket, claimId: randomUUID(), installId }, credentials);
        assert.equal(claimed.statusCode, 200);
        return { enrollmentId: claimed.json<{ enrollmentId: string }>().enrollmentId, credentials, installId };
    };
    const counterA = await enroll('Counter A');
    const counterB = await enroll('Counter B');
    const grant = await post(`${root}/grants`, { operationId: randomUUID(), enrollmentId: counterA.enrollmentId, skuId, quantity: 1 }, manager);
    assert.equal(grant.statusCode, 201);
    const { revision: grantRevision } = grant.json<{ revision: string }>();
    const snapshot = async () => (await get(`${root}/inventory`, manager)).json<Inventory>();
    const investigate = async (question: string, at: Inventory, enrollmentId?: string) => {
        providerError = undefined;
        const started = performance.now();
        const response = await post(`${root}/investigations`, { skuId, enrollmentId, question }, manager);
        assert.equal(response.statusCode, 200, response.body);
        const result = response.json<InvestigationResponse>();
        assert.equal(result.asOfRevision, at.revision);
        return { result, elapsedMs: Math.round(performance.now() - started) };
    };
    const modelAnswer = async (
        question: string,
        at: Inventory,
        expected: RegExp,
        fact: 'stock' | 'counter' | 'event',
        enrollmentId?: string,
    ) => {
        const { result, elapsedMs } = await investigate(question, at, enrollmentId);
        if (result.source !== 'model') {
            throw providerError ?? new Error(`${model.provider} GPT did not return a usable selection (${result.reason}) for: ${question}`);
        }
        assert.match(result.answer, expected);
        if (fact === 'event') {
            const eventId = result.facts[0]?.eventId;
            assert.ok(eventId);
            const event = await get(`${root}/ledger/events/${eventId}`, manager);
            assert.equal(event.statusCode, 200);
            assert.equal(event.json<LedgerEvent>().kind, 'grant');
            assert.equal(event.json<LedgerEvent>().revision, grantRevision);
        } else {
            assert.ok(result.facts.some(({ id }) => id === fact));
        }
        console.log(JSON.stringify({ question, answer: result.answer, model: result.model, evidence: result.facts, elapsedMs }));
    };
    const before = await snapshot();
    const postedQuestion = 'How many Trail Bottle units have posted as confirmed sales?';
    const grantAnswer = /A grant reserved 1 unit of Trail Bottle for Counter A/;
    await modelAnswer('Why can Counter B not sell the Trail Bottle?', before, /Counter B.*0 units in its cloud budget/, 'counter', counterB.enrollmentId);
    await modelAnswer(postedQuestion, before, /0 units posted as confirmed sales/, 'stock');
    await modelAnswer('What did the recorded grant to Counter A reserve for Trail Bottle?', before, grantAnswer, 'event', counterA.enrollmentId);
    assert.deepEqual(await snapshot(), before, 'Investigation must remain read-only before posting.');

    const sold = await post('/terminal/sales', {
        operationId: randomUUID(), deviceSeq: '1', occurredAt: new Date().toISOString(), lines: [{ skuId, quantity: 1 }],
    }, counterA.credentials, counterA.installId);
    assert.equal(sold.statusCode, 200, sold.body);
    const after = await snapshot();
    await modelAnswer(postedQuestion, after, /1 unit posted as confirmed sales/, 'stock');
    await modelAnswer('What does the ledger record about the grant of Trail Bottle to Counter A?', after, grantAnswer, 'event', counterA.enrollmentId);
    const offTopic = await investigate('How are you today?', after);
    assert.ok(offTopic.result.source === 'verified-facts' && offTopic.result.reason === 'insufficient');
    assert.deepEqual(await snapshot(), after, 'Investigation must remain read-only after posting.');
    console.log('Live GPT verification passed: five question-specific answers, two grant phrasings, verified citations, off-topic fallback and unchanged inventory.');
} finally {
    await app.close();
    await pool.end();
}
