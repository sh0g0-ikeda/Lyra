-- Conversation reset is a logical retirement, never a cascade delete. Historical
-- rows remain for billing/provider/idempotency audit but every public/model/worker
-- path must filter retired_at. One active replacement retains the episode scope.
--
-- Release gate: 059's unqualified ON CONFLICT target is incompatible after this
-- migration replaces the full unique index with a partial active index. Close
-- Orihime new-request admission, apply 065, deploy every API/worker role with the
-- 065-aware binary, then enable reset/admission. Once the first reset is used,
-- rolling back to a pre-065 binary is forbidden because it could expose retired
-- conversation data. This migration is not production authorization.

ALTER TABLE agent_chats
  ADD COLUMN retired_at timestamptz,
  ADD COLUMN retired_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;

DROP INDEX agent_chats_scope_unique;
CREATE UNIQUE INDEX agent_chats_active_scope_unique
  ON agent_chats(work_id,chapter_id,episode_id) NULLS NOT DISTINCT
  WHERE retired_at IS NULL;
CREATE INDEX agent_chats_retired_audit ON agent_chats(retired_at,id) WHERE retired_at IS NOT NULL;

CREATE TABLE agent_chat_resets (
  old_chat_id uuid PRIMARY KEY REFERENCES agent_chats(id) ON DELETE CASCADE,
  new_chat_id uuid NOT NULL UNIQUE REFERENCES agent_chats(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  organization_id uuid REFERENCES organizations(id) ON DELETE RESTRICT,
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (old_chat_id<>new_chat_id)
);

-- Account deletion may null actor_user_id on many receipts. Keep the live-user
-- idempotency guarantee without making those historical rows collide.
CREATE UNIQUE INDEX agent_chat_resets_actor_key_unique
  ON agent_chat_resets(actor_user_id,organization_id,idempotency_key) NULLS NOT DISTINCT
  WHERE actor_user_id IS NOT NULL;
