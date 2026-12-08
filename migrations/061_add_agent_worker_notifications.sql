-- Durable worker retry receipts and opt-in push notifications for work-chat
-- agent clients. Historical push tokens remain ineligible until a capable app
-- explicitly registers the sidecar capability.

CREATE TABLE agent_run_worker_failures (
  run_id uuid PRIMARY KEY REFERENCES agent_runs(id) ON DELETE CASCADE,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 20),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error_code text CHECK (last_error_code IS NULL OR char_length(last_error_code) BETWEEN 1 AND 100),
  terminal boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_run_worker_failures_due
  ON agent_run_worker_failures(next_attempt_at,run_id) WHERE terminal=false;

CREATE TABLE agent_push_capabilities (
  push_token_id uuid PRIMARY KEY REFERENCES mobile_push_tokens(id) ON DELETE CASCADE,
  work_chat_agent_v1 boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_push_capabilities_enabled
  ON agent_push_capabilities(push_token_id) WHERE work_chat_agent_v1=true;

CREATE TABLE agent_notification_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  chat_id uuid NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id uuid REFERENCES organizations(id) ON DELETE CASCADE,
  work_id uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type IN ('terminal','action_required')),
  run_status text NOT NULL CHECK (run_status IN ('waiting_user','completed','partially_completed','failed','cancelled')),
  wait_reason text CHECK (wait_reason IN ('clarification','approval','additional_credit','image_adoption','conflict')),
  state_version integer NOT NULL CHECK (state_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(run_id,state_version,event_type),
  CHECK ((event_type='action_required')=(run_status='waiting_user')),
  CHECK ((run_status='waiting_user')=(wait_reason IS NOT NULL))
);
CREATE INDEX agent_notification_outbox_user_created
  ON agent_notification_outbox(user_id,created_at DESC,id DESC);

CREATE TABLE agent_notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  outbox_id uuid NOT NULL REFERENCES agent_notification_outbox(id) ON DELETE CASCADE,
  push_token_id uuid NOT NULL REFERENCES mobile_push_tokens(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','sent','dead','cancelled')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 20),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  locked_at timestamptz,
  sent_at timestamptz,
  error_code text CHECK (error_code IS NULL OR char_length(error_code) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(outbox_id,push_token_id),
  CHECK ((status='processing')=(lease_token IS NOT NULL)),
  CHECK ((lease_token IS NULL)=(locked_at IS NULL)),
  CHECK ((status='sent')=(sent_at IS NOT NULL))
);
CREATE INDEX agent_notification_deliveries_claim
  ON agent_notification_deliveries(available_at,id)
  WHERE status IN ('pending','processing');
