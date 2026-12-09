CREATE ROLE delivery_app NOLOGIN;

CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE
);
CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  name text NOT NULL,
  password_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true
);
CREATE TABLE memberships (
  account_id uuid PRIMARY KEY REFERENCES accounts(id),
  role text NOT NULL CHECK (role IN ('admin', 'retailer', 'driver', 'warehouse')),
  organization_id uuid REFERENCES organizations(id),
  CHECK ((role = 'retailer') = (organization_id IS NOT NULL))
);
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id),
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_account ON sessions(account_id);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE invitations (
  token_hash text PRIMARY KEY,
  email text NOT NULL,
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('retailer', 'driver', 'warehouse')),
  organization_id uuid REFERENCES organizations(id),
  created_by uuid NOT NULL REFERENCES accounts(id),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  CHECK ((role = 'retailer') = (organization_id IS NOT NULL))
);

CREATE TABLE vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE
);
CREATE TABLE rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  service text NOT NULL CHECK (service IN ('doorstep', 'room', 'white_glove')),
  version integer NOT NULL CHECK (version > 0),
  base_cents integer NOT NULL CHECK (base_cents >= 0),
  included_pieces integer NOT NULL CHECK (included_pieces >= 0),
  extra_cents integer NOT NULL CHECK (extra_cents >= 0),
  promotion jsonb,
  volume_tiers jsonb NOT NULL DEFAULT '[]',
  created_by uuid NOT NULL REFERENCES accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, service, version)
);
CREATE SEQUENCE order_reference;
CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  reference text NOT NULL UNIQUE,
  request_id uuid NOT NULL,
  external_reference text NOT NULL DEFAULT '',
  recipient text NOT NULL,
  phone text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  street text NOT NULL,
  unit text NOT NULL DEFAULT '',
  city text NOT NULL,
  postal_code text NOT NULL,
  pickup text NOT NULL,
  delivery_date date,
  "window" text NOT NULL DEFAULT '',
  service text NOT NULL CHECK (service IN ('doorstep', 'room', 'white_glove')),
  instructions text NOT NULL DEFAULT '',
  handling text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'accepted' CHECK (status IN ('accepted', 'scheduled', 'out_for_delivery', 'delivered')),
  price_cents integer NOT NULL CHECK (price_cents >= 0),
  rate_snapshot jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, request_id),
  CHECK (phone <> '' OR email <> '')
);
CREATE INDEX orders_org_status ON orders(organization_id, status, created_at DESC);
CREATE TABLE order_items (
  order_id uuid PRIMARY KEY REFERENCES orders(id),
  description text NOT NULL,
  billable_pieces integer NOT NULL CHECK (billable_pieces BETWEEN 1 AND 30)
);
CREATE TABLE packages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id),
  serial integer NOT NULL CHECK (serial > 0),
  reference text NOT NULL UNIQUE,
  scan_code text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'expected' CHECK (status IN ('expected', 'picked_up', 'loaded', 'delivered', 'voided')),
  UNIQUE (order_id, serial)
);
CREATE TABLE routes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  service_date date NOT NULL,
  vehicle_id uuid NOT NULL REFERENCES vehicles(id),
  driver_id uuid NOT NULL REFERENCES accounts(id),
  driver_name text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'in_progress', 'completed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (service_date, vehicle_id),
  UNIQUE (service_date, driver_id)
);
CREATE INDEX routes_driver_date ON routes(driver_id, service_date);
CREATE TABLE route_stops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  route_id uuid NOT NULL REFERENCES routes(id),
  order_id uuid NOT NULL UNIQUE REFERENCES orders(id),
  position integer NOT NULL CHECK (position > 0),
  UNIQUE (route_id, position) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE order_events (
  number bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  package_id uuid REFERENCES packages(id),
  kind text NOT NULL,
  actor_id uuid NOT NULL REFERENCES accounts(id),
  operation_id uuid UNIQUE,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_timeline ON order_events(order_id, number DESC);
CREATE TABLE admin_events (
  number bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES accounts(id),
  kind text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE SCHEMA delivery_private;
REVOKE ALL ON SCHEMA delivery_private FROM PUBLIC;
GRANT USAGE ON SCHEMA delivery_private TO delivery_app;
CREATE FUNCTION delivery_private.actor() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('delivery.actor', true), '')::uuid
$$;
CREATE FUNCTION delivery_private.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT current_setting('delivery.role', true)
$$;
CREATE FUNCTION delivery_private.tenant() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('delivery.tenant', true), '')::uuid
$$;
CREATE FUNCTION delivery_private.assigned(target_order uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT FROM public.route_stops s JOIN public.routes r ON r.id = s.route_id
    WHERE s.order_id = target_order AND r.driver_id = delivery_private.actor()
      AND r.status IN ('published', 'in_progress', 'completed')
  )
$$;
REVOKE EXECUTE ON FUNCTION delivery_private.assigned(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION delivery_private.assigned(uuid) TO delivery_app;

GRANT SELECT ON organizations, vehicles TO delivery_app;
GRANT SELECT, INSERT ON rates, order_events, admin_events TO delivery_app;
GRANT SELECT, INSERT, UPDATE ON orders, order_items, packages, routes TO delivery_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON route_stops TO delivery_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO delivery_app;
ALTER TABLE rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE route_stops ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY rates_read ON rates FOR SELECT USING (
  delivery_private.role() = 'admin' OR organization_id = delivery_private.tenant()
);
CREATE POLICY rates_insert ON rates FOR INSERT WITH CHECK (
  delivery_private.role() = 'admin' AND created_by = delivery_private.actor()
);
CREATE POLICY order_read ON orders FOR SELECT USING (
  delivery_private.role() = 'admin' OR organization_id = delivery_private.tenant()
  OR (delivery_private.role() = 'driver' AND delivery_private.assigned(id))
);
CREATE POLICY order_insert ON orders FOR INSERT WITH CHECK (
  (delivery_private.role() = 'admin' OR organization_id = delivery_private.tenant()) AND created_by = delivery_private.actor()
);
CREATE POLICY order_update ON orders FOR UPDATE USING (
  delivery_private.role() = 'admin' OR organization_id = delivery_private.tenant()
  OR (delivery_private.role() = 'driver' AND delivery_private.assigned(id))
);
CREATE POLICY items_read ON order_items FOR SELECT USING (EXISTS (SELECT FROM orders WHERE id = order_id));
CREATE POLICY items_write ON order_items FOR ALL USING (
  delivery_private.role() IN ('admin', 'retailer') AND EXISTS (SELECT FROM orders WHERE id = order_id)
);
CREATE POLICY packages_read ON packages FOR SELECT USING (EXISTS (SELECT FROM orders WHERE id = order_id));
CREATE POLICY packages_insert ON packages FOR INSERT WITH CHECK (
  delivery_private.role() IN ('admin', 'retailer') AND EXISTS (SELECT FROM orders WHERE id = order_id)
);
CREATE POLICY packages_update ON packages FOR UPDATE USING (EXISTS (SELECT FROM orders WHERE id = order_id));
CREATE POLICY events_read ON order_events FOR SELECT USING (EXISTS (SELECT FROM orders WHERE id = order_id));
CREATE POLICY events_insert ON order_events FOR INSERT WITH CHECK (
  actor_id = delivery_private.actor() AND EXISTS (SELECT FROM orders WHERE id = order_id)
);
CREATE POLICY routes_read ON routes FOR SELECT USING (
  delivery_private.role() = 'admin' OR
  (delivery_private.role() = 'driver' AND driver_id = delivery_private.actor() AND status <> 'draft')
);
CREATE POLICY routes_admin ON routes FOR ALL USING (delivery_private.role() = 'admin');
CREATE POLICY routes_driver ON routes FOR UPDATE USING (
  delivery_private.role() = 'driver' AND driver_id = delivery_private.actor() AND status <> 'draft'
);
CREATE POLICY stops_read ON route_stops FOR SELECT USING (EXISTS (SELECT FROM routes WHERE id = route_id));
CREATE POLICY stops_admin ON route_stops FOR ALL USING (delivery_private.role() = 'admin');
CREATE POLICY admin_events_read ON admin_events FOR SELECT USING (delivery_private.role() = 'admin');
CREATE POLICY admin_events_insert ON admin_events FOR INSERT WITH CHECK (
  delivery_private.role() = 'admin' AND actor_id = delivery_private.actor()
);
