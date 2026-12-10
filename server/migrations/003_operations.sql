ALTER TABLE orders ADD COLUMN fulfillment_path text NOT NULL DEFAULT 'direct'
  CHECK (fulfillment_path IN ('direct', 'warehouse'));
ALTER TABLE orders DROP CONSTRAINT orders_status_check;
ALTER TABLE orders ADD CHECK (status IN ('accepted', 'scheduled', 'out_for_delivery', 'delivered', 'partial', 'failed'));
ALTER TABLE routes ADD COLUMN requires_completion boolean NOT NULL DEFAULT false;
UPDATE routes SET requires_completion = true WHERE status IN ('draft', 'published');
ALTER TABLE routes ALTER COLUMN requires_completion SET DEFAULT true;

CREATE TABLE warehouse_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code = upper(code)),
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true
);
INSERT INTO warehouse_locations (code, name) VALUES
  ('RECEIVING', 'Receiving'), ('RETURNS', 'Returns'), ('QUARANTINE', 'Quarantine');
ALTER TABLE packages ADD COLUMN location_id uuid REFERENCES warehouse_locations(id);
ALTER TABLE packages DROP CONSTRAINT packages_status_check;
ALTER TABLE packages ADD CHECK (status IN
  ('expected', 'picked_up', 'received', 'stored', 'loaded', 'delivered', 'voided', 'damaged', 'missing', 'returned'));
ALTER TABLE packages ADD CHECK (
  (status IN ('received', 'stored', 'returned') AND location_id IS NOT NULL) OR
  (status IN ('expected', 'picked_up', 'loaded', 'delivered', 'voided', 'missing') AND location_id IS NULL) OR
  (status = 'damaged')
);
CREATE INDEX packages_location ON packages(location_id) WHERE location_id IS NOT NULL;

CREATE TABLE package_movements (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  package_id uuid NOT NULL REFERENCES packages(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  route_id uuid REFERENCES routes(id),
  actor_id uuid NOT NULL REFERENCES accounts(id),
  operation_id uuid NOT NULL UNIQUE,
  kind text NOT NULL,
  from_status text NOT NULL,
  to_status text NOT NULL,
  from_location uuid REFERENCES warehouse_locations(id),
  to_location uuid REFERENCES warehouse_locations(id),
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX movements_piece ON package_movements(package_id, id DESC);
INSERT INTO package_movements
  (package_id, order_id, route_id, actor_id, operation_id, kind, from_status, to_status, created_at)
SELECT e.package_id, e.order_id, r.id, e.actor_id, e.operation_id, e.kind,
  e.details ->> 'from', e.details ->> 'to', e.created_at
FROM order_events e LEFT JOIN routes r ON r.id::text = e.details ->> 'route_id'
WHERE e.kind IN ('scan_pickup', 'scan_load', 'scan_deliver') AND e.package_id IS NOT NULL
  AND e.operation_id IS NOT NULL AND e.details ? 'from' AND e.details ? 'to'
ORDER BY e.number;

CREATE TABLE delivery_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id uuid NOT NULL UNIQUE,
  order_id uuid NOT NULL REFERENCES orders(id),
  route_id uuid NOT NULL REFERENCES routes(id),
  actor_id uuid NOT NULL REFERENCES accounts(id),
  outcome text NOT NULL CHECK (outcome IN ('delivered', 'partial', 'failed')),
  reason_code text,
  notes text NOT NULL DEFAULT '',
  signer text NOT NULL DEFAULT '',
  proof_unavailable text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX attempts_order ON delivery_attempts(order_id, created_at DESC);
CREATE TABLE proof_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES delivery_attempts(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  kind text NOT NULL CHECK (kind IN ('photo', 'signature')),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png')),
  data bytea NOT NULL CHECK (octet_length(data) BETWEEN 8 AND 1500000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX proof_order ON proof_files(order_id);

CREATE TABLE delivery_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id),
  package_id uuid REFERENCES packages(id),
  route_id uuid REFERENCES routes(id),
  actor_id uuid NOT NULL REFERENCES accounts(id),
  code text NOT NULL,
  notes text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES accounts(id),
  resolution text
);
CREATE INDEX exceptions_order ON delivery_exceptions(order_id, created_at DESC);
CREATE INDEX exceptions_open ON delivery_exceptions(created_at DESC) WHERE resolved_at IS NULL;

CREATE TABLE charge_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id uuid NOT NULL UNIQUE,
  order_id uuid NOT NULL REFERENCES orders(id),
  route_id uuid NOT NULL REFERENCES routes(id),
  actor_id uuid NOT NULL REFERENCES accounts(id),
  kind text NOT NULL CHECK (kind IN ('waiting', 'stairs', 'additional_item', 'other')),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 600),
  notes text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected')),
  amount_cents integer CHECK (amount_cents >= 0),
  decision text,
  decided_by uuid REFERENCES accounts(id),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((state = 'approved') = (amount_cents IS NOT NULL))
);
CREATE INDEX charges_order ON charge_proposals(order_id);

CREATE TABLE return_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id uuid NOT NULL UNIQUE,
  order_id uuid NOT NULL REFERENCES orders(id),
  actor_id uuid NOT NULL REFERENCES accounts(id),
  kind text NOT NULL CHECK (kind IN ('return', 'exchange')),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'rejected', 'received')),
  decision text,
  decided_by uuid REFERENCES accounts(id),
  decided_at timestamptz,
  replacement_order_id uuid REFERENCES orders(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE return_items (
  request_id uuid NOT NULL REFERENCES return_requests(id),
  package_id uuid NOT NULL REFERENCES packages(id),
  received_at timestamptz,
  PRIMARY KEY (request_id, package_id)
);
CREATE INDEX return_items_piece ON return_items(package_id);

CREATE TABLE tracking_links (
  order_id uuid PRIMARY KEY REFERENCES orders(id),
  nonce uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE TABLE instance_secrets (name text PRIMARY KEY, secret text NOT NULL);
INSERT INTO instance_secrets VALUES ('tracking', gen_random_uuid()::text || gen_random_uuid()::text);
CREATE TABLE notification_outbox (
  event_number bigint PRIMARY KEY REFERENCES order_events(number),
  order_id uuid NOT NULL REFERENCES orders(id),
  kind text NOT NULL,
  state text NOT NULL DEFAULT 'held' CHECK (state = 'held'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION delivery_private.stage_notification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.kind IN ('accepted', 'scheduled', 'out_for_delivery', 'delivered', 'partial', 'failed') THEN
    INSERT INTO public.notification_outbox (event_number, order_id, kind) VALUES (NEW.number, NEW.order_id, NEW.kind);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION delivery_private.stage_notification() FROM PUBLIC;
CREATE TRIGGER stage_notification AFTER INSERT ON order_events
  FOR EACH ROW EXECUTE FUNCTION delivery_private.stage_notification();

CREATE TABLE order_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  actor_id uuid NOT NULL REFERENCES accounts(id),
  entries jsonb NOT NULL,
  summary jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz
);
CREATE INDEX imports_org ON order_imports(organization_id, created_at DESC);

CREATE FUNCTION delivery_private.audit_actor(target uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT a.name FROM public.accounts a
  WHERE a.id = target AND delivery_private.role() = 'admin'
$$;
REVOKE EXECUTE ON FUNCTION delivery_private.audit_actor(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION delivery_private.audit_actor(uuid) TO delivery_app;

GRANT SELECT, INSERT ON warehouse_locations, delivery_attempts, proof_files, package_movements TO delivery_app;
GRANT SELECT, INSERT, UPDATE ON delivery_exceptions, charge_proposals, return_requests, return_items, tracking_links, order_imports TO delivery_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO delivery_app;
ALTER TABLE warehouse_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE package_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE proof_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE charge_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE return_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE return_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracking_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_imports ENABLE ROW LEVEL SECURITY;

CREATE POLICY warehouse_orders ON orders FOR SELECT USING (delivery_private.role() = 'warehouse');
CREATE POLICY warehouse_routes ON routes FOR SELECT USING (delivery_private.role() = 'warehouse');
CREATE POLICY location_read ON warehouse_locations FOR SELECT USING (delivery_private.role() IN ('admin', 'warehouse', 'driver'));
CREATE POLICY location_insert ON warehouse_locations FOR INSERT WITH CHECK (delivery_private.role() = 'admin');
CREATE POLICY movement_read ON package_movements FOR SELECT USING (
  delivery_private.role() IN ('admin', 'warehouse', 'driver') AND EXISTS (SELECT FROM orders WHERE id = order_id)
);
CREATE POLICY movement_insert ON package_movements FOR INSERT WITH CHECK (
  delivery_private.role() IN ('admin', 'warehouse', 'driver') AND actor_id = delivery_private.actor()
  AND EXISTS (SELECT FROM orders WHERE id = order_id)
  AND EXISTS (SELECT FROM packages WHERE id = package_id AND packages.order_id = package_movements.order_id)
);
CREATE POLICY attempts_read ON delivery_attempts FOR SELECT USING (
  delivery_private.role() IN ('admin', 'driver', 'retailer') AND EXISTS (SELECT FROM orders WHERE id = order_id)
);
CREATE POLICY attempts_insert ON delivery_attempts FOR INSERT WITH CHECK (
  delivery_private.role() = 'driver' AND actor_id = delivery_private.actor()
  AND EXISTS (SELECT FROM route_stops WHERE route_stops.route_id = delivery_attempts.route_id AND route_stops.order_id = delivery_attempts.order_id)
);
CREATE POLICY proof_read ON proof_files FOR SELECT USING (
  delivery_private.role() IN ('admin', 'driver', 'retailer') AND EXISTS (SELECT FROM orders WHERE id = order_id)
);
CREATE POLICY proof_insert ON proof_files FOR INSERT WITH CHECK (
  delivery_private.role() = 'driver' AND EXISTS (
    SELECT FROM delivery_attempts a WHERE a.id = attempt_id AND a.order_id = proof_files.order_id AND a.actor_id = delivery_private.actor()
  )
);
CREATE POLICY exception_read ON delivery_exceptions FOR SELECT USING (EXISTS (SELECT FROM orders WHERE id = order_id));
CREATE POLICY exception_insert ON delivery_exceptions FOR INSERT WITH CHECK (
  delivery_private.role() IN ('admin', 'warehouse', 'driver') AND actor_id = delivery_private.actor()
  AND EXISTS (SELECT FROM orders WHERE id = order_id)
);
CREATE POLICY exception_review ON delivery_exceptions FOR UPDATE USING (delivery_private.role() = 'admin');
CREATE POLICY charge_read ON charge_proposals FOR SELECT USING (
  delivery_private.role() IN ('admin', 'driver', 'retailer') AND EXISTS (SELECT FROM orders WHERE id = order_id)
);
CREATE POLICY charge_insert ON charge_proposals FOR INSERT WITH CHECK (
  delivery_private.role() = 'driver' AND actor_id = delivery_private.actor()
  AND EXISTS (SELECT FROM route_stops WHERE route_stops.route_id = charge_proposals.route_id AND route_stops.order_id = charge_proposals.order_id)
);
CREATE POLICY charge_review ON charge_proposals FOR UPDATE USING (delivery_private.role() = 'admin');
CREATE POLICY returns_read ON return_requests FOR SELECT USING (EXISTS (SELECT FROM orders WHERE id = order_id));
CREATE POLICY returns_insert ON return_requests FOR INSERT WITH CHECK (
  delivery_private.role() IN ('admin', 'retailer') AND actor_id = delivery_private.actor()
  AND EXISTS (SELECT FROM orders WHERE id = order_id)
);
CREATE POLICY returns_review ON return_requests FOR UPDATE USING (
  delivery_private.role() IN ('admin', 'warehouse') AND EXISTS (SELECT FROM orders WHERE id = order_id)
);
CREATE POLICY return_item_read ON return_items FOR SELECT USING (EXISTS (SELECT FROM return_requests WHERE id = request_id));
CREATE POLICY return_item_insert ON return_items FOR INSERT WITH CHECK (
  delivery_private.role() IN ('admin', 'retailer') AND EXISTS (
    SELECT FROM return_requests r JOIN packages p ON p.order_id = r.order_id WHERE r.id = request_id AND p.id = package_id
  )
);
CREATE POLICY return_item_receive ON return_items FOR UPDATE USING (
  delivery_private.role() IN ('admin', 'warehouse') AND EXISTS (SELECT FROM return_requests WHERE id = request_id)
);
CREATE POLICY tracking_authorized ON tracking_links FOR ALL USING (
  delivery_private.role() IN ('admin', 'retailer') AND EXISTS (SELECT FROM orders WHERE id = order_id)
);
CREATE POLICY imports_authorized ON order_imports FOR ALL USING (
  delivery_private.role() = 'admin' OR organization_id = delivery_private.tenant()
);
