-- Orihime's metered reasoning balance is separate from image-job credits.
-- A refill consumes existing Lyra credits and mints bounded JPY-micro cost-cap
-- lots in one transaction; provider reservations then settle against those lots.

-- Public/user uploads remain capped at 5 MiB. Server-authorized saved or
-- generated rasters share the existing 20 MiB stored-image contract without
-- changing the legacy upload DTO or trusting a caller-provided flag.
ALTER TABLE agent_image_artifacts
  DROP CONSTRAINT agent_image_artifacts_size_bytes_check,
  ADD CONSTRAINT agent_image_artifacts_size_bytes_check CHECK (
    size_bytes BETWEEN 1 AND CASE
      WHEN provenance->>'ingest_trust'='trusted_saved' THEN 20971520
      ELSE 5242880
    END
  );

CREATE TABLE orihime_budget_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  organization_id uuid REFERENCES organizations(id) ON DELETE CASCADE,
  auto_charge boolean NOT NULL DEFAULT true,
  initial_granted_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orihime_budget_accounts_scope_check CHECK ((user_id IS NULL) <> (organization_id IS NULL))
);
CREATE UNIQUE INDEX orihime_budget_accounts_user_unique
  ON orihime_budget_accounts(user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX orihime_budget_accounts_organization_unique
  ON orihime_budget_accounts(organization_id) WHERE organization_id IS NOT NULL;

CREATE TABLE orihime_budget_funding_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES orihime_budget_accounts(id) ON DELETE CASCADE,
  funding_kind text NOT NULL CHECK (funding_kind IN ('paid_credit','promo_initial','promo_unknown')),
  source_credit_ledger_id uuid REFERENCES credit_ledger(id) ON DELETE SET NULL,
  source_bucket text NOT NULL CHECK (source_bucket IN ('monthly','purchased','promotional')),
  source_credits integer NOT NULL CHECK (source_credits >= 0 AND source_credits <= 10),
  verified_revenue_micro_jpy bigint NOT NULL CHECK (verified_revenue_micro_jpy >= 0),
  minted_cost_cap_micro_jpy bigint NOT NULL CHECK (minted_cost_cap_micro_jpy > 0),
  available_cost_cap_micro_jpy bigint NOT NULL CHECK (
    available_cost_cap_micro_jpy >= 0 AND available_cost_cap_micro_jpy <= minted_cost_cap_micro_jpy
  ),
  pricing_version text NOT NULL CHECK (char_length(pricing_version) BETWEEN 1 AND 100),
  source_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(source_snapshot)='object' AND octet_length(source_snapshot::text) <= 65536
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orihime_budget_funding_lots_provenance_check CHECK (
    (funding_kind='paid_credit' AND source_bucket IN ('monthly','purchased')
      AND source_credits > 0 AND verified_revenue_micro_jpy > 0
      AND jsonb_typeof(source_snapshot->'source_credit_ledger_id')='string')
    OR (funding_kind='promo_initial' AND source_credit_ledger_id IS NULL AND source_bucket='promotional'
      AND source_credits > 0 AND verified_revenue_micro_jpy=0)
    OR (funding_kind='promo_unknown' AND source_bucket IN ('monthly','purchased')
      AND source_credits > 0 AND verified_revenue_micro_jpy=0
      AND jsonb_typeof(source_snapshot->'source_credit_ledger_id')='string')
  )
);
CREATE UNIQUE INDEX orihime_budget_funding_lots_initial_unique
  ON orihime_budget_funding_lots(account_id) WHERE funding_kind='promo_initial';
CREATE UNIQUE INDEX orihime_budget_funding_lots_source_unique
  ON orihime_budget_funding_lots(source_credit_ledger_id,source_bucket,funding_kind)
  WHERE source_credit_ledger_id IS NOT NULL;
CREATE INDEX orihime_budget_funding_lots_available
  ON orihime_budget_funding_lots(account_id,created_at,id)
  WHERE available_cost_cap_micro_jpy > 0;

CREATE TABLE orihime_budget_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES orihime_budget_accounts(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (event_type IN (
    'initial_grant','manual_refill','auto_refill','auto_charge_updated',
    'reserved','settled','held','released'
  )),
  idempotency_key uuid,
  source_credit_ledger_id uuid REFERENCES credit_ledger(id) ON DELETE SET NULL,
  amount_micro_jpy bigint NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(metadata)='object' AND octet_length(metadata::text) <= 65536
  ),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX orihime_budget_events_idempotency_unique
  ON orihime_budget_events(account_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX orihime_budget_events_account_created
  ON orihime_budget_events(account_id,created_at,id);

CREATE TABLE orihime_budget_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES orihime_budget_accounts(id) ON DELETE CASCADE,
  run_id uuid NOT NULL,
  call_id text NOT NULL CHECK (char_length(call_id) BETWEEN 1 AND 200),
  attempt integer NOT NULL CHECK (attempt BETWEEN 1 AND 100),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','held','settled','released')),
  maximum_cost_micro_jpy bigint NOT NULL CHECK (maximum_cost_micro_jpy > 0),
  actual_cost_micro_jpy bigint CHECK (actual_cost_micro_jpy IS NULL OR actual_cost_micro_jpy >= 0),
  model text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 256),
  rate_metadata jsonb NOT NULL CHECK (jsonb_typeof(rate_metadata)='object' AND octet_length(rate_metadata::text) <= 65536),
  usage_metadata jsonb CHECK (usage_metadata IS NULL OR (jsonb_typeof(usage_metadata)='object' AND octet_length(usage_metadata::text) <= 65536)),
  provider_request_id text CHECK (provider_request_id IS NULL OR char_length(provider_request_id) BETWEEN 1 AND 512),
  hold_reason text CHECK (hold_reason IS NULL OR hold_reason IN ('transport','http','invalid_response','settlement')),
  provider_status integer CHECK (provider_status IS NULL OR provider_status BETWEEN 100 AND 599),
  settled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id,run_id,call_id,attempt),
  CONSTRAINT orihime_budget_reservations_state_check CHECK (
    (status='reserved' AND actual_cost_micro_jpy IS NULL AND hold_reason IS NULL AND settled_at IS NULL)
    OR (status='held' AND hold_reason IS NOT NULL AND settled_at IS NULL)
    OR (status='settled' AND actual_cost_micro_jpy IS NOT NULL AND actual_cost_micro_jpy <= maximum_cost_micro_jpy
      AND hold_reason IS NULL AND settled_at IS NOT NULL)
    OR (status='released' AND actual_cost_micro_jpy IS NULL AND hold_reason IS NULL AND settled_at IS NOT NULL)
  )
);
CREATE INDEX orihime_budget_reservations_account_status
  ON orihime_budget_reservations(account_id,status,created_at,id);
CREATE INDEX orihime_budget_reservations_held
  ON orihime_budget_reservations(updated_at,id) WHERE status='held';

CREATE TABLE orihime_budget_reservation_allocations (
  reservation_id uuid NOT NULL REFERENCES orihime_budget_reservations(id) ON DELETE CASCADE,
  funding_lot_id uuid NOT NULL REFERENCES orihime_budget_funding_lots(id) ON DELETE CASCADE,
  reserved_micro_jpy bigint NOT NULL CHECK (reserved_micro_jpy > 0),
  settled_micro_jpy bigint NOT NULL DEFAULT 0 CHECK (
    settled_micro_jpy >= 0 AND settled_micro_jpy <= reserved_micro_jpy
  ),
  PRIMARY KEY(reservation_id,funding_lot_id)
);
CREATE INDEX orihime_budget_reservation_allocations_lot
  ON orihime_budget_reservation_allocations(funding_lot_id,reservation_id);

-- Durable replay for provider responses produced inside asynchronous generation
-- jobs. Requests/prompts are represented only by their digest; the owning job
-- supplies authorization and retention through its existing scope and cascade.
CREATE TABLE orihime_job_provider_results (
  job_id uuid NOT NULL REFERENCES generation_jobs(id) ON DELETE CASCADE,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  occurrence integer NOT NULL CHECK (occurrence BETWEEN 1 AND 100),
  reservation_id uuid REFERENCES orihime_budget_reservations(id) ON DELETE SET NULL,
  provider_request_id text CHECK (
    provider_request_id IS NULL OR char_length(provider_request_id) BETWEEN 1 AND 512
  ),
  actual_cost_micro_jpy bigint NOT NULL CHECK (actual_cost_micro_jpy >= 0),
  usage_metadata jsonb NOT NULL CHECK (
    jsonb_typeof(usage_metadata)='object' AND octet_length(usage_metadata::text) <= 65536
  ),
  response_json jsonb NOT NULL CHECK (
    jsonb_typeof(response_json)='object' AND octet_length(response_json::text) <= 2097152
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(job_id,request_hash,occurrence)
);
CREATE UNIQUE INDEX orihime_job_provider_results_reservation_unique
  ON orihime_job_provider_results(reservation_id) WHERE reservation_id IS NOT NULL;

-- Synchronous autofill replays are owned by agent steps, separate from jobs.
CREATE TABLE orihime_step_provider_results (
  step_id uuid NOT NULL REFERENCES agent_run_steps(id) ON DELETE CASCADE,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  occurrence integer NOT NULL CHECK (occurrence BETWEEN 1 AND 100),
  reservation_id uuid REFERENCES orihime_budget_reservations(id) ON DELETE SET NULL,
  provider_request_id text CHECK (
    provider_request_id IS NULL OR char_length(provider_request_id) BETWEEN 1 AND 512
  ),
  actual_cost_micro_jpy bigint NOT NULL CHECK (actual_cost_micro_jpy >= 0),
  usage_metadata jsonb NOT NULL CHECK (
    jsonb_typeof(usage_metadata)='object' AND octet_length(usage_metadata::text) <= 65536
  ),
  response_json jsonb NOT NULL CHECK (
    jsonb_typeof(response_json)='object' AND octet_length(response_json::text) <= 2097152
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(step_id,request_hash,occurrence)
);
CREATE UNIQUE INDEX orihime_step_provider_results_reservation_unique
  ON orihime_step_provider_results(reservation_id) WHERE reservation_id IS NOT NULL;
