-- NEW database for both brands. Do not run over the old single-store schema.
BEGIN;
CREATE TABLE IF NOT EXISTS mylook_sessions (
  id uuid PRIMARY KEY,
  brand text NOT NULL CHECK(brand IN ('ljp','essex')),
  token_hash text UNIQUE NOT NULL,
  payment_ref uuid UNIQUE NOT NULL,
  state text NOT NULL CHECK (state IN ('approved','checkout_creating','checkout','paid','expired','deleted')),
  photo_key text,
  photo_check jsonb NOT NULL,
  checkout_url text,
  paid_order_id text,
  UNIQUE(brand,paid_order_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours')
);
CREATE INDEX IF NOT EXISTS mylook_session_expiry_idx ON mylook_sessions(expires_at);
CREATE TABLE IF NOT EXISTS mylook_jobs (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES mylook_sessions(id) ON DELETE CASCADE,
  sort_order int NOT NULL CHECK(sort_order BETWEEN 0 AND 2),
  product jsonb NOT NULL,
  engine text NOT NULL CHECK(engine IN('fashn','nano')),
  state text NOT NULL DEFAULT 'waiting' CHECK(state IN('waiting','submitting','queued','checking','completed','failed','unknown')),
  attempts int NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 2),
  provider_id text,
  result_key text,
  message text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(session_id,sort_order)
);
CREATE INDEX IF NOT EXISTS mylook_jobs_session_idx ON mylook_jobs(session_id);
CREATE TABLE IF NOT EXISTS mylook_daily_limits (
  day date NOT NULL DEFAULT current_date,
  bucket text NOT NULL,
  used int NOT NULL DEFAULT 0 CHECK(used >= 0),
  PRIMARY KEY(day,bucket)
);
CREATE TABLE IF NOT EXISTS mylook_payment_events (
  brand text NOT NULL CHECK(brand IN ('ljp','essex')),
  order_id text NOT NULL,
  PRIMARY KEY(brand,order_id),
  payment_ref uuid,
  disposition text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
