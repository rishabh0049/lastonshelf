import { z } from 'zod';
import { MAX_LINES, MAX_QUANTITY, compareText } from '@lastonshelf/domain';

export const protocolVersion = 1;
export const uuid = z.uuid().refine((value) => value === value.toLowerCase(), 'Use a canonical lowercase UUID');
export const quantity = z.number().int().min(1).max(MAX_QUANTITY);
export const maxCounter = 9_223_372_036_854_775_807n;
export const revision = z
    .string()
    .refine(
        (value) => /^(0|[1-9]\d{0,18})$/.test(value) && value === value.trim() && BigInt(value) <= maxCounter,
        'Use a nonnegative canonical bigint string',
    );
export const timestamp = z.iso
    .datetime({ precision: 3 })
    .refine((value) => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
export const token = z
    .string()
    .length(43)
    .regex(/^[A-Za-z0-9_-]{43}$/);
export const label = z.string().trim().min(1).max(60);
export const scenario = z.enum(['last-unit', 'retail']);
export const strategy = z.enum(['equal', 'historical', 'trailing', 'exponential']);
export const lineSchema = z.strictObject({ skuId: uuid, quantity });
export const saleSchema = z.strictObject({
    operationId: uuid,
    deviceSeq: revision.refine((value) => value !== '0'),
    occurredAt: timestamp,
    lines: z
        .array(lineSchema)
        .min(1)
        .max(MAX_LINES)
        .refine((items) => new Set(items.map((item) => item.skuId)).size === items.length, 'SKU IDs must be distinct'),
});
export const inviteSchema = z.strictObject({ operationId: uuid, label });
export const claimSchema = z.strictObject({ ticket: token, installId: uuid, claimId: uuid });
export const grantSchema = z.strictObject({ operationId: uuid, enrollmentId: uuid, skuId: uuid, quantity });
export const allocationApprovalSchema = z.strictObject({
    operationId: uuid,
    skuId: uuid,
    asOfRevision: revision,
    grants: z.array(z.strictObject({ enrollmentId: uuid, quantity })).min(1).max(20)
        .refine((grants) => new Set(grants.map(({ enrollmentId }) => enrollmentId)).size === grants.length, 'Counter IDs must be distinct'),
});
export const lifecycleSchema = z.strictObject({ operationId: uuid, state: z.enum(['draining', 'revoked']) });
export const cursorSchema = z.strictObject({
    after: revision.default('0'),
    through: revision.optional(),
    limit: z
        .string()
        .regex(/^[1-9]\d{0,2}$/)
        .transform(Number)
        .pipe(z.number().max(200))
        .optional(),
});
export const recentLedgerCursorSchema = z.strictObject({
    before: revision.optional(),
    through: cursorSchema.shape.through,
    limit: cursorSchema.shape.limit,
});
export const replaySchema = z.strictObject({
    scenario: z.enum(['last-unit', 'skew', 'shift']),
    seed: z.number().int().min(0).max(0xffffffff),
});
export const forecastSchema = z.strictObject({
    skuId: uuid,
    strategy,
    seed: z.number().int().min(0).max(0xffffffff).default(42),
});
export const investigationSchema = z.strictObject({
    question: z.string().trim().min(1).max(300),
    skuId: uuid,
    enrollmentId: uuid.optional(),
});

export type Sale = z.infer<typeof saleSchema>;
export type GrantCommand = z.infer<typeof grantSchema>;
export type AllocationApproval = z.infer<typeof allocationApprovalSchema>;
export type Invite = z.infer<typeof inviteSchema>;
export type Claim = z.infer<typeof claimSchema>;
export type Cursor = z.output<typeof cursorSchema>;
export type RecentLedgerCursor = z.output<typeof recentLedgerCursorSchema>;
export type ForecastStrategy = z.infer<typeof strategy>;

export type CatalogItem = { skuId: string; label: string; code: string };
export type Enrollment = {
    id: string;
    label: string;
    status: 'invited' | 'active' | 'draining' | 'revoked';
    lifecycleRevision: string;
    lastSyncAt: string | null;
};
export const provisionSchema = z.strictObject({
    storeId: uuid,
    enrollmentId: uuid,
    label,
    protocolVersion: z.number().int(),
    lifecycleRevision: revision,
    state: z.enum(['active', 'draining', 'revoked']),
    catalog: z
        .array(z.strictObject({ skuId: uuid, label, code: z.string().min(1).max(30) }))
        .min(1)
        .max(500)
        .refine((items) => new Set(items.map((item) => item.skuId)).size === items.length),
});
export type Provisioned = z.infer<typeof provisionSchema>;
export const grantEvent = z.strictObject({
    grantId: uuid,
    enrollmentId: uuid,
    skuId: uuid,
    quantity,
    revision,
});
export type Grant = z.infer<typeof grantEvent>;
export const changesSchema = z.strictObject({
    grants: z.array(grantEvent).max(200),
    through: revision,
    nextAfter: revision,
    hasMore: z.boolean(),
    enrollmentId: uuid,
    state: z.enum(['active', 'draining', 'revoked']),
    lifecycleRevision: revision,
});
export const acknowledgmentSchema = z.strictObject({
    operationId: uuid,
    enrollmentId: uuid,
    status: z.literal('posted'),
    eventId: uuid,
    revision,
});
export type Acknowledgment = z.infer<typeof acknowledgmentSchema>;
export type LedgerEvent = {
    revision: string;
    eventId: string;
    kind: string;
    recordedAt: string;
    payload: Record<string, unknown>;
};
export type LedgerPage = { events: LedgerEvent[]; through: string; nextAfter: string; hasMore: boolean };
export type RecentLedgerPage = { events: LedgerEvent[]; through: string; nextBefore: string | null };
export type Inventory = {
    storeId: string;
    revision: string;
    enrollments: Enrollment[];
    stock: (CatalogItem & { opening: number; unallocated: number; posted: number; outstanding: number })[];
    budgets: { enrollmentId: string; skuId: string; outstanding: number }[];
};
export type InvestigationModelInfo = { provider: 'groq' | 'openai'; model: string };
export type InvestigationFact = { id: string; text: string; eventId?: string; revision?: string };
export type InvestigationResponse = {
    asOfRevision: string;
    heading: string;
    facts: InvestigationFact[];
    uncertainty: string;
} & (
    | { source: 'model'; answer: string; model: InvestigationModelInfo }
    | { source: 'verified-facts'; reason: 'not-configured' | 'busy' | 'unavailable' | 'invalid' | 'insufficient'; model?: InvestigationModelInfo }
);
export type ManagerDashboard = {
    inventory: Inventory;
    ledger: RecentLedgerPage;
    investigationModel?: InvestigationModelInfo | null;
};

export function canonicalSale(sale: Sale): Sale {
    return {
        operationId: sale.operationId,
        deviceSeq: sale.deviceSeq,
        occurredAt: sale.occurredAt,
        lines: sale.lines
            .map(({ skuId, quantity }) => ({ skuId, quantity }))
            .sort((a, b) => compareText(a.skuId, b.skuId)),
    };
}
