CREATE TABLE integration_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  actor_id uuid NOT NULL REFERENCES accounts(id),
  name text NOT NULL,
  prefix text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['orders:write','orders:read','labels:read','tracking:read']),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX integration_credentials_org ON integration_credentials(organization_id, created_at DESC);
CREATE TABLE integration_requests (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  idempotency_key text NOT NULL,
  body_hash text NOT NULL,
  order_id uuid NOT NULL REFERENCES orders(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id,idempotency_key)
);
INSERT INTO instance_secrets VALUES ('webhook', gen_random_uuid()::text || gen_random_uuid()::text);
CREATE TABLE webhook_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  actor_id uuid NOT NULL REFERENCES accounts(id),
  name text NOT NULL,
  url text,
  sandbox_failures integer NOT NULL DEFAULT 0 CHECK (sandbox_failures BETWEEN 0 AND 4),
  events text[] NOT NULL CHECK (cardinality(events) > 0 AND events <@ ARRAY['order.status_changed','delivery.completed']),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX webhook_subscriptions_org ON webhook_subscriptions(organization_id);
CREATE TABLE webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES webhook_subscriptions(id),
  event_number bigint REFERENCES order_events(number),
  kind text NOT NULL CHECK (kind IN ('order.status_changed','delivery.completed','webhook.test')),
  payload jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','retry','delivered','failed','canceled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_at timestamptz NOT NULL DEFAULT now(),
  leased_until timestamptz,
  lease_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subscription_id,event_number,kind)
);
CREATE INDEX webhook_due ON webhook_deliveries(next_at) WHERE state IN ('pending','retry');
CREATE INDEX webhook_delivery_subscription ON webhook_deliveries(subscription_id,created_at DESC);
CREATE TABLE webhook_attempts (
  delivery_id uuid NOT NULL REFERENCES webhook_deliveries(id),
  attempt integer NOT NULL CHECK (attempt > 0),
  sent_at timestamptz NOT NULL DEFAULT now(),
  status_code integer,
  outcome text NOT NULL,
  signature text,
  signature_time text,
  PRIMARY KEY (delivery_id,attempt)
);

CREATE FUNCTION delivery_private.queue_webhooks() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public.webhook_deliveries (subscription_id,event_number,kind,payload)
  SELECT w.id,NEW.event_number,event.kind,jsonb_build_object('order_id',o.id,'reference',o.reference,'status',NEW.kind,
    'occurred_at',NEW.created_at,'event',event.kind)
  FROM public.orders o JOIN public.webhook_subscriptions w ON w.organization_id=o.organization_id AND w.revoked_at IS NULL
  CROSS JOIN (VALUES ('order.status_changed'),('delivery.completed')) AS event(kind)
  WHERE o.id=NEW.order_id AND event.kind=ANY(w.events)
    AND (event.kind <> 'delivery.completed' OR NEW.kind='delivered')
  ON CONFLICT (subscription_id,event_number,kind) DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION delivery_private.queue_webhooks() FROM PUBLIC;
CREATE TRIGGER queue_webhooks AFTER INSERT ON notification_outbox
  FOR EACH ROW EXECUTE FUNCTION delivery_private.queue_webhooks();

GRANT SELECT, INSERT, UPDATE ON integration_credentials,webhook_subscriptions TO delivery_app;
GRANT SELECT, INSERT ON integration_requests,webhook_deliveries TO delivery_app;
GRANT SELECT ON webhook_attempts TO delivery_app;
ALTER TABLE integration_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_attempts ENABLE ROW LEVEL SECURITY;
CREATE POLICY integration_key_scope ON integration_credentials FOR ALL USING
  (delivery_private.role()='admin' OR (organization_id=delivery_private.tenant() AND delivery_private.role()='retailer'));
CREATE POLICY integration_idempotency_scope ON integration_requests FOR ALL USING
  (organization_id=delivery_private.tenant() AND delivery_private.role()='retailer');
CREATE POLICY webhook_subscription_scope ON webhook_subscriptions FOR ALL USING
  (delivery_private.role()='admin' OR (organization_id=delivery_private.tenant() AND delivery_private.role()='retailer'));
CREATE POLICY webhook_delivery_read ON webhook_deliveries FOR SELECT USING
  (EXISTS (SELECT FROM webhook_subscriptions WHERE id=subscription_id));
CREATE POLICY webhook_sandbox_test ON webhook_deliveries FOR INSERT WITH CHECK
  (kind='webhook.test' AND EXISTS (SELECT FROM webhook_subscriptions WHERE id=subscription_id AND revoked_at IS NULL));
CREATE POLICY webhook_attempt_read ON webhook_attempts FOR SELECT USING
  (EXISTS (SELECT FROM webhook_deliveries WHERE id=delivery_id));
