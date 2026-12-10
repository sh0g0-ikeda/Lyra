-- Record the exact verified event/payment/grant association. Legacy rows are
-- deliberately not backfilled by credit count, price, or timestamp proximity.
-- The organization writer already emits purchased_grant. Preserve that public
-- ledger kind while adding its positive, organization-scoped DB contract.
SET LOCAL lock_timeout = '5s';
ALTER TABLE credit_ledger
  DROP CONSTRAINT credit_ledger_type_check,
  ADD CONSTRAINT credit_ledger_type_check CHECK (
    type IN ('signup_bonus', 'monthly_grant', 'purchase', 'purchase_reversal', 'consume', 'refund')
    OR (type = 'purchased_grant' AND organization_id IS NOT NULL)
  ) NOT VALID;
ALTER TABLE credit_ledger
  DROP CONSTRAINT credit_ledger_amount_sign_check,
  ADD CONSTRAINT credit_ledger_amount_sign_check CHECK (
    (type IN ('consume', 'purchase_reversal') AND amount < 0)
    OR (type IN ('signup_bonus', 'monthly_grant', 'purchase', 'purchased_grant', 'refund') AND amount > 0)
  ) NOT VALID;
ALTER TABLE credit_ledger VALIDATE CONSTRAINT credit_ledger_type_check;
ALTER TABLE credit_ledger VALIDATE CONSTRAINT credit_ledger_amount_sign_check;

CREATE TABLE stripe_credit_grant_evidence (
  credit_ledger_id uuid PRIMARY KEY REFERENCES credit_ledger(id) ON DELETE RESTRICT,
  payment_record_id uuid NOT NULL UNIQUE REFERENCES payment_records(id) ON DELETE RESTRICT,
  stripe_event_id text NOT NULL UNIQUE REFERENCES processed_stripe_events(stripe_event_id) ON DELETE RESTRICT,
  amount_jpy integer NOT NULL CHECK (amount_jpy >= 0),
  granted_credits integer NOT NULL CHECK (granted_credits > 0),
  credit_bucket text NOT NULL CHECK (credit_bucket IN ('monthly', 'purchased')),
  payment_kind text NOT NULL CHECK (payment_kind IN ('subscription', 'credit_purchase')),
  external_type text NOT NULL CHECK (external_type IN ('checkout', 'invoice')),
  external_id text NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT stripe_credit_grant_evidence_kind_bucket_check CHECK (
    (payment_kind = 'subscription' AND credit_bucket = 'monthly')
    OR (payment_kind = 'credit_purchase' AND credit_bucket = 'purchased' AND external_type = 'checkout')
  ),
  UNIQUE (external_type, external_id)
);

CREATE FUNCTION lyra_guard_stripe_credit_grant_evidence()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Stripe credit grant evidence is immutable' USING ERRCODE = '23514';
  END IF;
  PERFORM 1
  FROM credit_ledger ledger
  INNER JOIN payment_records payment ON payment.id = NEW.payment_record_id
  INNER JOIN processed_stripe_events event ON event.stripe_event_id = NEW.stripe_event_id
  WHERE ledger.id = NEW.credit_ledger_id
    AND ledger.stripe_event_id = NEW.stripe_event_id
    AND ledger.mobile_store_event_key IS NULL
    AND ledger.user_id IS NOT DISTINCT FROM payment.user_id
    AND ledger.organization_id IS NOT DISTINCT FROM payment.organization_id
    AND ledger.amount = NEW.granted_credits
    AND payment.granted_credits = NEW.granted_credits
    AND payment.amount_jpy = NEW.amount_jpy
    AND payment.credit_bucket = NEW.credit_bucket
    AND payment.kind = NEW.payment_kind
    AND payment.status = 'paid'
    AND (
      (NEW.credit_bucket = 'monthly' AND ledger.type = 'monthly_grant')
      OR (NEW.credit_bucket = 'purchased' AND (
        (ledger.organization_id IS NULL AND ledger.type = 'purchase')
        OR (ledger.organization_id IS NOT NULL AND ledger.type = 'purchased_grant')
      ))
    )
    AND (
      (NEW.external_type = 'checkout' AND payment.stripe_checkout_session_id = NEW.external_id
        AND payment.stripe_invoice_id IS NULL
        AND event.event_type IN ('checkout.session.completed', 'checkout.session.async_payment_succeeded'))
      OR (NEW.external_type = 'invoice' AND payment.stripe_invoice_id = NEW.external_id
        AND payment.stripe_checkout_session_id IS NULL AND event.event_type = 'invoice.paid')
    )
  FOR SHARE OF ledger, payment, event;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Stripe credit grant evidence does not match its verified sources' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER stripe_credit_grant_evidence_guard
  BEFORE INSERT OR UPDATE OR DELETE ON stripe_credit_grant_evidence
  FOR EACH ROW EXECUTE FUNCTION lyra_guard_stripe_credit_grant_evidence();
