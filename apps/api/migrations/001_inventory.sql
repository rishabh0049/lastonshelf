CREATE TABLE stores (
    id uuid PRIMARY KEY,
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
    expires_at timestamptz NOT NULL
);

CREATE TABLE stock (
    store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    sku_id uuid NOT NULL,
    code text NOT NULL,
    label text NOT NULL,
    opening integer NOT NULL CHECK (opening BETWEEN 0 AND 1000000000),
    unallocated integer NOT NULL CHECK (unallocated >= 0),
    posted integer NOT NULL DEFAULT 0 CHECK (posted >= 0),
    CHECK (unallocated + posted <= opening),
    PRIMARY KEY (store_id, sku_id),
    UNIQUE (store_id, code)
);

CREATE TABLE enrollments (
    store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    id uuid NOT NULL,
    label text NOT NULL,
    status text NOT NULL CHECK (status IN ('invited', 'active', 'draining', 'revoked')),
    install_id uuid,
    lifecycle_revision bigint NOT NULL CHECK (lifecycle_revision > 0),
    last_sync_at timestamptz,
    PRIMARY KEY (store_id, id),
    UNIQUE (store_id, install_id)
);

CREATE TABLE sessions (
    digest text PRIMARY KEY,
    role text NOT NULL CHECK (role IN ('manager', 'terminal')),
    store_id uuid REFERENCES stores(id) ON DELETE CASCADE,
    enrollment_id uuid,
    install_id uuid,
    expires_at timestamptz NOT NULL,
    CHECK ((role = 'manager' AND store_id IS NOT NULL AND enrollment_id IS NULL AND install_id IS NULL)
        OR (role = 'terminal' AND ((store_id IS NULL AND enrollment_id IS NULL AND install_id IS NULL)
            OR (store_id IS NOT NULL AND enrollment_id IS NOT NULL AND install_id IS NOT NULL)))),
    FOREIGN KEY (store_id, enrollment_id) REFERENCES enrollments(store_id, id) ON DELETE CASCADE
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE INDEX sessions_scope ON sessions(store_id, enrollment_id);

CREATE TABLE enrollment_claims (
    ticket_digest text PRIMARY KEY,
    store_id uuid NOT NULL,
    enrollment_id uuid NOT NULL,
    expires_at timestamptz NOT NULL,
    claim_id uuid,
    claimed_session text,
    CHECK ((claim_id IS NULL) = (claimed_session IS NULL)),
    FOREIGN KEY (store_id, enrollment_id) REFERENCES enrollments(store_id, id) ON DELETE CASCADE,
    UNIQUE (store_id, enrollment_id)
);

CREATE TABLE terminal_budgets (
    store_id uuid NOT NULL,
    enrollment_id uuid NOT NULL,
    sku_id uuid NOT NULL,
    outstanding integer NOT NULL CHECK (outstanding BETWEEN 0 AND 1000000000),
    PRIMARY KEY (store_id, enrollment_id, sku_id),
    FOREIGN KEY (store_id, enrollment_id) REFERENCES enrollments(store_id, id) ON DELETE CASCADE,
    FOREIGN KEY (store_id, sku_id) REFERENCES stock(store_id, sku_id) ON DELETE CASCADE
);
CREATE INDEX budgets_by_sku ON terminal_budgets(store_id, sku_id);

CREATE TABLE ledger_events (
    store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    revision bigint NOT NULL CHECK (revision > 0),
    event_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('opening', 'invited', 'activated', 'draining', 'revoked', 'grant', 'sale', 'reconciliation')),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    payload jsonb NOT NULL,
    PRIMARY KEY (store_id, revision),
    UNIQUE (store_id, event_id)
);

CREATE TABLE grants (
    store_id uuid NOT NULL,
    grant_id uuid NOT NULL,
    enrollment_id uuid NOT NULL,
    sku_id uuid NOT NULL,
    quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000000000),
    revision bigint NOT NULL,
    PRIMARY KEY (store_id, grant_id),
    UNIQUE (store_id, revision),
    FOREIGN KEY (store_id, enrollment_id) REFERENCES enrollments(store_id, id) ON DELETE CASCADE,
    FOREIGN KEY (store_id, sku_id) REFERENCES stock(store_id, sku_id) ON DELETE CASCADE,
    FOREIGN KEY (store_id, revision) REFERENCES ledger_events(store_id, revision) ON DELETE CASCADE
);
CREATE INDEX grants_pull ON grants(store_id, enrollment_id, revision);

CREATE TABLE sales (
    store_id uuid NOT NULL,
    enrollment_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    device_seq bigint NOT NULL CHECK (device_seq > 0),
    occurred_at timestamptz NOT NULL,
    request_digest text NOT NULL,
    revision bigint NOT NULL,
    PRIMARY KEY (store_id, enrollment_id, operation_id),
    UNIQUE (store_id, enrollment_id, device_seq),
    UNIQUE (store_id, revision),
    FOREIGN KEY (store_id, enrollment_id) REFERENCES enrollments(store_id, id) ON DELETE CASCADE,
    FOREIGN KEY (store_id, revision) REFERENCES ledger_events(store_id, revision) ON DELETE CASCADE
);

CREATE TABLE sale_lines (
    store_id uuid NOT NULL,
    enrollment_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    sku_id uuid NOT NULL,
    quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000000000),
    PRIMARY KEY (store_id, enrollment_id, operation_id, sku_id),
    FOREIGN KEY (store_id, enrollment_id, operation_id) REFERENCES sales(store_id, enrollment_id, operation_id) ON DELETE CASCADE,
    FOREIGN KEY (store_id, sku_id) REFERENCES stock(store_id, sku_id) ON DELETE CASCADE
);

CREATE TABLE operations (
    store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    author_scope uuid NOT NULL,
    command_kind text NOT NULL,
    operation_id uuid NOT NULL,
    canonical_payload text NOT NULL,
    payload_digest text NOT NULL,
    response_status integer NOT NULL CHECK (response_status BETWEEN 200 AND 499),
    response_body jsonb NOT NULL,
    PRIMARY KEY (store_id, author_scope, command_kind, operation_id)
);
CREATE INDEX stores_expiry ON stores(expires_at);
