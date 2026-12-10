-- Preserve legacy run economics while allowing the opt-in 100-credit Orihime
-- policy. Existing funding lots, reservations and incurred usage are unchanged.
SET LOCAL lock_timeout = '5s';

ALTER TABLE orihime_budget_funding_lots
  DROP CONSTRAINT orihime_budget_funding_lots_source_credits_check,
  ADD CONSTRAINT orihime_budget_funding_lots_source_credits_check
    CHECK (source_credits >= 0 AND source_credits <= 100) NOT VALID;
ALTER TABLE orihime_budget_funding_lots
  VALIDATE CONSTRAINT orihime_budget_funding_lots_source_credits_check;

ALTER TABLE agent_runs
  ADD COLUMN orihime_budget_policy_version smallint NOT NULL DEFAULT 1,
  ADD CONSTRAINT agent_runs_orihime_budget_policy_version_check
    CHECK (orihime_budget_policy_version IN (1, 2)) NOT VALID;
ALTER TABLE agent_runs
  VALIDATE CONSTRAINT agent_runs_orihime_budget_policy_version_check;
