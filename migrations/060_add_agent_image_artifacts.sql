-- Agent image candidates remain isolated from official entity/page images until
-- an explicit, revision-fenced adoption transaction commits. Upload intents and
-- quote receipts are durable so a retry or process restart never infers work
-- from chat text and never creates a second paid generation.
CREATE TABLE agent_image_artifacts (
  id UUID PRIMARY KEY,
  chat_id UUID NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
  run_id UUID REFERENCES agent_runs(id) ON DELETE SET NULL,
  step_id UUID REFERENCES agent_run_steps(id) ON DELETE SET NULL,
  generation_job_id UUID REFERENCES generation_jobs(id) ON DELETE SET NULL,
  owner_user_id UUID NOT NULL REFERENCES users(id),
  organization_id UUID REFERENCES organizations(id),
  work_id UUID NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('reference','candidate')),
  status TEXT NOT NULL CHECK (status IN ('available','candidate','adopted','discarded')),
  purpose TEXT NOT NULL CHECK (purpose IN ('character','appearance','composition','style','result')),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  s3_key TEXT CHECK (s3_key IS NULL OR (char_length(s3_key) BETWEEN 1 AND 1024 AND position(chr(92) in s3_key)=0)),
  thumbnail_s3_key TEXT CHECK (thumbnail_s3_key IS NULL OR (char_length(thumbnail_s3_key) BETWEEN 1 AND 1024 AND position(chr(92) in thumbnail_s3_key)=0)),
  upload_state TEXT NOT NULL DEFAULT 'ready' CHECK (upload_state IN ('pending','ready')),
  client_request_id UUID,
  content_sha256 TEXT CHECK (content_sha256 IS NULL OR content_sha256 ~ '^[0-9a-f]{64}$'),
  target_type TEXT CHECK (target_type IN ('entity','page')),
  target_id UUID,
  target_revision TEXT CHECK (target_revision IS NULL OR char_length(target_revision) BETWEEN 1 AND 256),
  generation_input_revision TEXT CHECK (generation_input_revision IS NULL OR char_length(generation_input_revision) BETWEEN 1 AND 256),
  source_artifact_ids JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(source_artifact_ids)='array' AND jsonb_array_length(source_artifact_ids)<=32),
  regeneration_count INTEGER NOT NULL DEFAULT 0 CHECK (regeneration_count BETWEEN 0 AND 5),
  provenance JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(provenance)='object'),
  review JSONB CHECK (review IS NULL OR jsonb_typeof(review)='object'),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision>0),
  adoption_key UUID,
  adopted_at TIMESTAMPTZ,
  retained_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((target_type IS NULL AND target_id IS NULL AND target_revision IS NULL) OR (target_type IS NOT NULL AND target_id IS NOT NULL AND target_revision IS NOT NULL)),
  CHECK ((kind='reference' AND status='available') OR (kind='candidate' AND status IN ('candidate','adopted','discarded'))),
  CHECK ((upload_state='pending' AND s3_key IS NULL)
    OR (upload_state='ready' AND (s3_key IS NOT NULL OR (kind='candidate' AND status='candidate')))),
  CHECK ((client_request_id IS NULL AND content_sha256 IS NULL) OR (client_request_id IS NOT NULL AND content_sha256 IS NOT NULL AND kind='reference')),
  CHECK ((status='adopted')=(adopted_at IS NOT NULL)),
  CHECK ((status='adopted')=(adoption_key IS NOT NULL))
);
CREATE INDEX agent_image_artifacts_generation_job ON agent_image_artifacts(generation_job_id) WHERE generation_job_id IS NOT NULL;
CREATE UNIQUE INDEX agent_image_artifacts_upload_request_unique ON agent_image_artifacts(chat_id,owner_user_id,client_request_id) WHERE client_request_id IS NOT NULL;
CREATE INDEX agent_image_artifacts_scoped_recent ON agent_image_artifacts(chat_id,created_at DESC);
CREATE INDEX agent_image_artifacts_run ON agent_image_artifacts(run_id,created_at,id) WHERE run_id IS NOT NULL;
CREATE INDEX agent_image_artifacts_work_status ON agent_image_artifacts(work_id,status,created_at DESC);

-- quote_token is a short-lived server credential. It is never returned through
-- the agent API or logged; retaining it here is what makes an already-reviewed
-- quote usable after a process restart. Deleting the run removes the receipt.
CREATE TABLE agent_generation_quote_receipts (
  quote_id UUID PRIMARY KEY REFERENCES generation_quotes(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  step_id UUID NOT NULL REFERENCES agent_run_steps(id) ON DELETE CASCADE,
  artifact_id UUID NOT NULL REFERENCES agent_image_artifacts(id) ON DELETE CASCADE,
  actor_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  organization_id UUID REFERENCES organizations(id) ON DELETE RESTRICT,
  work_id UUID NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  chat_id UUID NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
  quote_token TEXT NOT NULL CHECK (char_length(quote_token) BETWEEN 32 AND 256),
  amount_credits INTEGER NOT NULL CHECK (amount_credits >= 0),
  input_revision TEXT NOT NULL CHECK (char_length(input_revision) BETWEEN 1 AND 256),
  image_model TEXT,
  request_key UUID,
  accepted_job_id UUID REFERENCES generation_jobs(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  accepted_at TIMESTAMPTZ,
  UNIQUE(run_id,step_id,quote_id),
  UNIQUE(accepted_job_id),
  CHECK ((request_key IS NULL AND accepted_job_id IS NULL AND accepted_at IS NULL)
    OR (request_key IS NOT NULL AND accepted_job_id IS NOT NULL AND accepted_at IS NOT NULL))
);

-- Agent quote acceptance marks the legacy quote dispatcher complete in the
-- admission transaction and writes this dedicated intent. Therefore an older
-- dispatcher can never race an agent candidate onto the official-image queue.
CREATE TABLE agent_generation_dispatches (
  quote_id UUID PRIMARY KEY REFERENCES generation_quotes(id) ON DELETE CASCADE,
  job_id UUID NOT NULL UNIQUE REFERENCES generation_jobs(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','dispatching','dispatched','cancelled')),
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((status='dispatching')=(lease_token IS NOT NULL)
    AND (lease_token IS NULL)=(lease_expires_at IS NULL))
);
CREATE INDEX agent_generation_dispatches_claim ON agent_generation_dispatches(next_attempt_at,created_at,quote_id)
  WHERE status IN ('pending','dispatching');
