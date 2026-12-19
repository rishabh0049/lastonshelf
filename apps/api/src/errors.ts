export class RequestError extends Error {
    readonly status: number;
    readonly code: string;
    readonly retryable: boolean;

    constructor(status: number, code: string, message: string, retryable = false) {
        super(message);
        this.status = status;
        this.code = code;
        this.retryable = retryable;
    }
}

export function missing() {
    return new RequestError(404, 'scope_not_found', 'The resource is unavailable in this workspace.');
}

export function unauthorized() {
    return new RequestError(401, 'session_required', 'Connect with the original workspace or terminal session.');
}
