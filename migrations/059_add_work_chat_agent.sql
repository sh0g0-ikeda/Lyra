-- Durable, additive work-chat agent state. The migration alone enables no route
-- or worker; runtime admission remains behind WORK_CHAT_AGENT_ENABLED.

CREATE TABLE agent_chats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_id uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  chapter_id uuid REFERENCES chapters(id) ON DELETE CASCADE,
  episode_id uuid REFERENCES episodes(id) ON DELETE CASCADE,
  scope_type text NOT NULL CHECK (scope_type IN ('work','chapter','episode')),
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  latest_sequence integer NOT NULL DEFAULT 0 CHECK (latest_sequence >= 0),
  max_self_regenerations integer NOT NULL DEFAULT 2 CHECK (max_self_regenerations BETWEEN 0 AND 5),
  settings_version integer NOT NULL DEFAULT 1 CHECK (settings_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agent_chats_scope_shape CHECK (
    (scope_type='work' AND chapter_id IS NULL AND episode_id IS NULL)
    OR (scope_type='chapter' AND chapter_id IS NOT NULL AND episode_id IS NULL)
    OR (scope_type='episode' AND chapter_id IS NOT NULL AND episode_id IS NOT NULL)
  )
);
CREATE UNIQUE INDEX agent_chats_scope_unique
  ON agent_chats(work_id,chapter_id,episode_id) NULLS NOT DISTINCT;
CREATE INDEX agent_chats_work_updated ON agent_chats(work_id,updated_at DESC,id DESC);

CREATE TABLE agent_chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id uuid NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
  sequence integer NOT NULL CHECK (sequence > 0),
  role text NOT NULL CHECK (role IN ('user','assistant','system')),
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  run_id uuid,
  text text NOT NULL CHECK (char_length(text) <= 16000),
  attachment_ids uuid[] NOT NULL DEFAULT '{}'::uuid[] CHECK (cardinality(attachment_ids) <= 512),
  context jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(context)='object' AND octet_length(context::text) <= 65536),
  client_request_id uuid,
  request_hash text CHECK (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(chat_id,sequence),
  CONSTRAINT agent_chat_messages_actor_shape CHECK (
    (role='user' AND actor_user_id IS NOT NULL AND client_request_id IS NOT NULL AND request_hash IS NOT NULL)
    OR (role<>'user' AND client_request_id IS NULL AND request_hash IS NULL)
  )
);
CREATE UNIQUE INDEX agent_chat_messages_client_request_unique
  ON agent_chat_messages(chat_id,actor_user_id,client_request_id)
  WHERE client_request_id IS NOT NULL;
CREATE INDEX agent_chat_messages_history ON agent_chat_messages(chat_id,sequence DESC);

CREATE TABLE agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id uuid NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
  request_message_id uuid NOT NULL UNIQUE REFERENCES agent_chat_messages(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  organization_id uuid REFERENCES organizations(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued','running','waiting_user','waiting_job','cancel_requested',
    'completed','partially_completed','failed','cancelled'
  )),
  wait_reason text CHECK (wait_reason IN ('clarification','approval','additional_credit','image_adoption','conflict')),
  state_version integer NOT NULL DEFAULT 1 CHECK (state_version > 0),
  processing_token uuid,
  lease_expires_at timestamptz,
  worker_id text CHECK (worker_id IS NULL OR char_length(worker_id) BETWEEN 1 AND 200),
  cancel_requested_at timestamptz,
  cancel_requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  cancel_idempotency_key uuid,
  partial_info jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(partial_info)='object' AND octet_length(partial_info::text) <= 2097152),
  error_code text CHECK (error_code IS NULL OR char_length(error_code) BETWEEN 1 AND 100),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agent_runs_wait_shape CHECK ((status='waiting_user')=(wait_reason IS NOT NULL)),
  CONSTRAINT agent_runs_lease_shape CHECK ((processing_token IS NULL)=(lease_expires_at IS NULL) AND (processing_token IS NULL)=(worker_id IS NULL)),
  CONSTRAINT agent_runs_cancel_shape CHECK ((cancel_requested_at IS NULL)=(cancel_requested_by IS NULL) AND (cancel_requested_at IS NULL)=(cancel_idempotency_key IS NULL)),
  CONSTRAINT agent_runs_terminal_shape CHECK (
    (status IN ('completed','partially_completed','failed','cancelled'))=(completed_at IS NOT NULL)
  )
);
ALTER TABLE agent_chat_messages
  ADD CONSTRAINT agent_chat_messages_run_fk FOREIGN KEY(run_id) REFERENCES agent_runs(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX agent_runs_active_chat_unique ON agent_runs(chat_id)
  WHERE status IN ('running','waiting_user','waiting_job','cancel_requested');
CREATE INDEX agent_runs_claim ON agent_runs(created_at,id)
  WHERE status IN ('queued','running','cancel_requested');
CREATE INDEX agent_runs_chat_history ON agent_runs(chat_id,created_at DESC,id DESC);

CREATE TABLE agent_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','stale','superseded','executed')),
  summary text NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 4000),
  impact text NOT NULL CHECK (char_length(impact) <= 8000),
  outside_scope boolean NOT NULL,
  amount_credits integer NOT NULL CHECK (amount_credits >= 0),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(run_id,version)
);
CREATE INDEX agent_proposals_run_latest ON agent_proposals(run_id,version DESC);

CREATE TABLE agent_proposal_items (
  id uuid PRIMARY KEY,
  proposal_id uuid NOT NULL REFERENCES agent_proposals(id) ON DELETE CASCADE,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  operation text NOT NULL CHECK (operation IN (
    'update_entity','create_entity','update_story','update_panel','update_page',
    'update_layout','page_structure','panel_structure','generate_page','generate_reference','update_settings'
  )),
  target_type text NOT NULL CHECK (target_type IN ('work','chapter','episode','entity','page','panel','chat')),
  target_id uuid NOT NULL,
  base_revision text NOT NULL CHECK (char_length(base_revision) BETWEEN 1 AND 256),
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 500),
  before_summary text NOT NULL CHECK (char_length(before_summary) <= 4000),
  after_summary text NOT NULL CHECK (char_length(after_summary) <= 4000),
  amount_credits integer NOT NULL CHECK (amount_credits >= 0),
  depends_on uuid[] NOT NULL DEFAULT '{}'::uuid[] CHECK (cardinality(depends_on) <= 512),
  command jsonb NOT NULL CHECK (octet_length(command::text) <= 2097152),
  UNIQUE(proposal_id,ordinal)
);

CREATE TABLE agent_proposal_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid NOT NULL UNIQUE REFERENCES agent_proposals(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  decision text NOT NULL CHECK (decision IN ('approve','reject')),
  proposal_version integer NOT NULL CHECK (proposal_version > 0),
  proposal_digest text NOT NULL CHECK (proposal_digest ~ '^[0-9a-f]{64}$'),
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(actor_user_id,idempotency_key)
);

CREATE TABLE agent_run_steps (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  proposal_item_id uuid NOT NULL UNIQUE REFERENCES agent_proposal_items(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  label text NOT NULL CHECK (char_length(label) <= 500),
  operation text NOT NULL CHECK (operation IN (
    'update_entity','create_entity','update_story','update_panel','update_page',
    'update_layout','page_structure','panel_structure','generate_page','generate_reference','update_settings'
  )),
  target_type text NOT NULL CHECK (target_type IN ('work','chapter','episode','entity','page','panel','chat')),
  target_id uuid NOT NULL,
  idempotency_key uuid NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending','running','waiting_job','completed','failed','skipped','cancelled','undo_completed','undo_conflict'
  )),
  before_revision text CHECK (before_revision IS NULL OR char_length(before_revision) <= 256),
  after_revision text CHECK (after_revision IS NULL OR char_length(after_revision) <= 256),
  result jsonb CHECK (result IS NULL OR octet_length(result::text) <= 2097152),
  error_code text CHECK (error_code IS NULL OR char_length(error_code) BETWEEN 1 AND 100),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(run_id,ordinal),
  CONSTRAINT agent_run_steps_completion_shape CHECK ((status='completed')=(completed_at IS NOT NULL))
);
CREATE INDEX agent_run_steps_run ON agent_run_steps(run_id,ordinal);

CREATE TABLE agent_step_generation_jobs (
  step_id uuid NOT NULL REFERENCES agent_run_steps(id) ON DELETE CASCADE,
  job_id uuid NOT NULL UNIQUE REFERENCES generation_jobs(id) ON DELETE RESTRICT,
  attempt_number integer NOT NULL CHECK (attempt_number >= 0),
  purpose text NOT NULL CHECK (purpose IN ('initial','self_regeneration','technical_retry')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(step_id,attempt_number,purpose)
);

CREATE TABLE agent_change_items (
  id uuid PRIMARY KEY,
  step_id uuid NOT NULL REFERENCES agent_run_steps(id) ON DELETE CASCADE,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  label text NOT NULL CHECK (char_length(label) <= 500),
  resource_type text NOT NULL CHECK (resource_type IN ('work','chapter','episode','entity','page','panel','chat')),
  resource_id uuid NOT NULL,
  before_revision text CHECK (before_revision IS NULL OR char_length(before_revision) <= 256),
  after_revision text NOT NULL CHECK (char_length(after_revision) BETWEEN 1 AND 256),
  before_fingerprint text CHECK (before_fingerprint IS NULL OR before_fingerprint ~ '^[0-9a-f]{64}$'),
  after_fingerprint text NOT NULL CHECK (after_fingerprint ~ '^[0-9a-f]{64}$'),
  before_snapshot jsonb,
  after_snapshot jsonb NOT NULL,
  inverse_command jsonb NOT NULL,
  depends_on uuid[] NOT NULL DEFAULT '{}'::uuid[] CHECK (cardinality(depends_on) <= 512),
  undo_status text NOT NULL DEFAULT 'available' CHECK (undo_status IN ('available','undone','conflict')),
  undo_reason text CHECK (undo_reason IS NULL OR char_length(undo_reason) <= 1000),
  undone_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(step_id,ordinal),
  CONSTRAINT agent_change_items_json_bounds CHECK (
    (before_snapshot IS NULL OR octet_length(before_snapshot::text) <= 2097152)
    AND octet_length(after_snapshot::text) <= 2097152
    AND octet_length(inverse_command::text) <= 2097152
  ),
  CONSTRAINT agent_change_items_undo_shape CHECK ((undo_status='undone')=(undone_at IS NOT NULL))
);
CREATE INDEX agent_change_items_step ON agent_change_items(step_id,ordinal);

CREATE TABLE agent_undo_previews (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','expired','cancelled')),
  selected_change_ids uuid[] NOT NULL DEFAULT '{}'::uuid[] CHECK (cardinality(selected_change_ids) <= 4096),
  metadata jsonb NOT NULL CHECK (octet_length(metadata::text) <= 2097152),
  confirm_idempotency_key uuid,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,
  CONSTRAINT agent_undo_previews_confirmation_shape CHECK (
    (status='confirmed' AND confirmed_at IS NOT NULL AND confirm_idempotency_key IS NOT NULL)
    OR (status<>'confirmed' AND confirmed_at IS NULL AND confirm_idempotency_key IS NULL)
  )
);
CREATE UNIQUE INDEX agent_undo_previews_confirm_request
  ON agent_undo_previews(actor_user_id,confirm_idempotency_key)
  WHERE confirm_idempotency_key IS NOT NULL;
CREATE INDEX agent_undo_previews_run ON agent_undo_previews(run_id,created_at DESC);

CREATE TABLE agent_resource_claims (
  resource_type text NOT NULL CHECK (resource_type IN ('work','chapter','episode','entity','page','panel','chat')),
  resource_id uuid NOT NULL,
  step_id uuid NOT NULL REFERENCES agent_run_steps(id) ON DELETE CASCADE,
  lease_token uuid NOT NULL,
  lease_expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(resource_type,resource_id)
);
CREATE INDEX agent_resource_claims_recovery ON agent_resource_claims(lease_expires_at);

CREATE OR REPLACE FUNCTION lyra_guard_agent_proposal_content()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.run_id,NEW.version,NEW.digest,NEW.summary,NEW.impact,NEW.outside_scope,
         NEW.amount_credits,NEW.expires_at,NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.run_id,OLD.version,OLD.digest,OLD.summary,OLD.impact,OLD.outside_scope,
         OLD.amount_credits,OLD.expires_at,OLD.created_at) THEN
    RAISE EXCEPTION 'Agent proposal content is immutable'
      USING ERRCODE='23514',CONSTRAINT='agent_proposal_content_immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER agent_proposal_content_immutable
  BEFORE UPDATE ON agent_proposals FOR EACH ROW EXECUTE FUNCTION lyra_guard_agent_proposal_content();

CREATE OR REPLACE FUNCTION lyra_guard_agent_proposal_item_content()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Agent proposal items are immutable'
      USING ERRCODE='23514',CONSTRAINT='agent_proposal_item_immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER agent_proposal_item_immutable
  BEFORE UPDATE ON agent_proposal_items FOR EACH ROW EXECUTE FUNCTION lyra_guard_agent_proposal_item_content();
