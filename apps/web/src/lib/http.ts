export class ApiError extends Error {
    readonly status: number;
    readonly code: string;
    readonly retryAfterMs: number;

    constructor(status: number, code: string, message: string, retryAfterMs: number) {
        super(message);
        this.status = status;
        this.code = code;
        this.retryAfterMs = retryAfterMs;
    }
}

export async function api<T>(
    path: string,
    options: { body?: object; installId?: string; timeoutMs?: number } = {},
): Promise<T> {
    const response = await fetch(`/api/v1${path}`, {
        method: options.body ? 'POST' : 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: {
            ...(options.body ? { 'content-type': 'application/json' } : {}),
            ...(options.installId ? { 'x-lastonshelf-install': options.installId } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(options.timeoutMs ?? 8_000),
    });
    if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        const retry = Number(response.headers.get('retry-after'));
        throw new ApiError(
            response.status,
            payload?.code ?? 'request_failed',
            payload?.message ?? 'The server could not complete the request.',
            Number.isFinite(retry) && retry > 0 ? Math.min(retry * 1000, 300_000) : 0,
        );
    }
    return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}
