CREATE TABLE warehouses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL UNIQUE, point jsonb,
  CHECK (length(name) BETWEEN 1 AND 80)
);
INSERT INTO warehouses (id,name) VALUES ('00000000-0000-4000-8000-000000000001','Main warehouse');
ALTER TABLE warehouse_locations ADD COLUMN warehouse_id uuid NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001' REFERENCES warehouses(id);
ALTER TABLE warehouse_locations DROP CONSTRAINT warehouse_locations_code_key;
ALTER TABLE warehouse_locations ADD UNIQUE (warehouse_id,code);
ALTER TABLE vehicles ADD COLUMN planning jsonb NOT NULL DEFAULT '{}';
ALTER TABLE routes ADD COLUMN logistics jsonb NOT NULL DEFAULT '[]';
CREATE TABLE delivery_zones (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL UNIQUE, profile jsonb NOT NULL);
CREATE TABLE delivery_planning (
  order_id uuid PRIMARY KEY REFERENCES orders(id), profile jsonb NOT NULL
);
CREATE TABLE route_plans (
  route_id uuid PRIMARY KEY REFERENCES routes(id), approved_by uuid NOT NULL REFERENCES accounts(id),
  approved_at timestamptz NOT NULL DEFAULT now(), plan jsonb NOT NULL, invalidated boolean NOT NULL DEFAULT false
);
CREATE TABLE automation_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  gps_seconds integer NOT NULL DEFAULT 30 CHECK (gps_seconds BETWEEN 10 AND 180)
);
INSERT INTO automation_settings DEFAULT VALUES;
CREATE TABLE route_locations (
  route_id uuid PRIMARY KEY REFERENCES routes(id), driver_id uuid NOT NULL REFERENCES accounts(id),
  lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  accuracy double precision NOT NULL CHECK (accuracy BETWEEN 0 AND 10000),
  eta_order_id uuid REFERENCES orders(id), eta_at timestamptz, eta_mode text CHECK (eta_mode IN ('approximate','road')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION delivery_private.stop_route_location() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.status <> 'in_progress' OR NEW.driver_id <> OLD.driver_id THEN
    DELETE FROM public.route_locations WHERE route_id=NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION delivery_private.stop_route_location() FROM PUBLIC;
CREATE TRIGGER stop_route_location AFTER UPDATE OF status,driver_id ON routes
FOR EACH ROW EXECUTE FUNCTION delivery_private.stop_route_location();

CREATE TABLE notification_preferences (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id), profile jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE notification_outbox ADD COLUMN processed_at timestamptz;
UPDATE notification_outbox SET processed_at=now();
CREATE OR REPLACE FUNCTION delivery_private.stage_notification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.kind IN ('accepted','route_published','out_for_delivery','delivered','partial','failed') THEN
    INSERT INTO public.notification_outbox(event_number,order_id,kind) VALUES (NEW.number,NEW.order_id,NEW.kind);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TABLE notification_templates (
  kind text NOT NULL, channel text NOT NULL CHECK (channel IN ('sms','email')),
  language text NOT NULL CHECK (language IN ('en','fr')), subject text NOT NULL, body text NOT NULL,
  PRIMARY KEY (kind,channel,language)
);
CREATE TABLE notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES orders(id),
  source text NOT NULL, kind text NOT NULL, channel text NOT NULL CHECK (channel IN ('sms','email')),
  language text NOT NULL CHECK (language IN ('en','fr')), state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','retry','simulated','sent','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0, next_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (order_id,channel,source)
);
CREATE TABLE notification_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, delivery_id uuid NOT NULL REFERENCES notification_deliveries(id),
  result text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE delivery_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES orders(id),
  service_date date NOT NULL, requested_date date, kind text NOT NULL CHECK (kind IN ('confirm','reschedule')),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE NULLS NOT DISTINCT (order_id,service_date,kind,requested_date)
);
CREATE TABLE store_connectors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id),
  provider text NOT NULL CHECK (provider IN ('shopify','woocommerce')), name text NOT NULL,
  secret text NOT NULL, profile jsonb NOT NULL, active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE store_activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, connector_id uuid NOT NULL REFERENCES store_connectors(id),
  receipt text NOT NULL, external_id text, order_id uuid REFERENCES orders(id), result text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (connector_id,receipt)
);
CREATE TABLE store_imported_orders (
  organization_id uuid NOT NULL REFERENCES organizations(id), provider text NOT NULL CHECK (provider IN ('shopify','woocommerce')),
  source text NOT NULL, external_id text NOT NULL, order_id uuid NOT NULL REFERENCES orders(id),
  PRIMARY KEY (organization_id,provider,source,external_id)
);
CREATE UNIQUE INDEX one_active_store ON store_connectors(organization_id,provider,(profile->>'source')) WHERE active;
CREATE UNIQUE INDEX store_order_once ON store_activity(connector_id,external_id) WHERE result='imported';
CREATE INDEX store_connector_tenant ON store_connectors(organization_id,created_at DESC);
CREATE INDEX notification_pending ON notification_deliveries(next_at) WHERE state IN ('pending','retry');
CREATE INDEX notification_history ON notification_deliveries(created_at DESC);
CREATE INDEX notification_scan ON notification_outbox(event_number) WHERE processed_at IS NULL;
CREATE INDEX routing_order_candidates ON orders(delivery_date,created_at) WHERE status='accepted';
CREATE INDEX routing_package_order ON packages(order_id) WHERE status <> 'voided';
CREATE INDEX routing_route_status_date ON routes(status,service_date);
ALTER TABLE delivery_exceptions ADD COLUMN operation_id uuid UNIQUE;
ALTER TABLE delivery_attempts ADD COLUMN request_hash text;

ALTER TABLE warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_planning ENABLE ROW LEVEL SECURITY;
ALTER TABLE route_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE route_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_connectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_activity ENABLE ROW LEVEL SECURITY;
GRANT SELECT,INSERT,UPDATE ON warehouses,delivery_zones,delivery_planning,route_plans,automation_settings TO delivery_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON route_locations TO delivery_app;
GRANT UPDATE (planning) ON vehicles TO delivery_app;
GRANT SELECT (id,organization_id,provider,name,profile,active,created_at) ON store_connectors TO delivery_app;
GRANT SELECT ON store_activity TO delivery_app;
CREATE POLICY warehouse_read ON warehouses FOR SELECT USING (delivery_private.role() IN ('admin','warehouse','driver'));
CREATE POLICY vehicle_read ON vehicles FOR SELECT USING (true);
CREATE POLICY vehicle_planning_admin ON vehicles FOR UPDATE USING (delivery_private.role()='admin') WITH CHECK (delivery_private.role()='admin');
CREATE POLICY warehouse_write ON warehouses FOR ALL USING (delivery_private.role()='admin') WITH CHECK (delivery_private.role()='admin');
CREATE POLICY zone_admin ON delivery_zones FOR ALL USING (delivery_private.role()='admin') WITH CHECK (delivery_private.role()='admin');
CREATE POLICY plan_admin ON delivery_planning FOR ALL USING (delivery_private.role()='admin') WITH CHECK (delivery_private.role()='admin');
CREATE POLICY plan_warehouse ON delivery_planning FOR SELECT USING (
  delivery_private.role()='warehouse' AND EXISTS(SELECT 1 FROM orders WHERE id=order_id AND fulfillment_path='warehouse')
);
CREATE POLICY approved_plan_admin ON route_plans FOR ALL USING (delivery_private.role()='admin') WITH CHECK (delivery_private.role()='admin');
CREATE POLICY gps_settings_read ON automation_settings FOR SELECT USING (delivery_private.role() IN ('admin','driver'));
CREATE POLICY gps_settings_write ON automation_settings FOR UPDATE USING (delivery_private.role()='admin') WITH CHECK (delivery_private.role()='admin');
CREATE POLICY gps_read ON route_locations FOR SELECT USING (
  delivery_private.role()='admin' OR (delivery_private.role()='driver' AND driver_id=delivery_private.actor())
);
CREATE POLICY gps_driver ON route_locations FOR ALL USING (
  delivery_private.role()='driver' AND driver_id=delivery_private.actor()
) WITH CHECK (
  delivery_private.role()='driver' AND driver_id=delivery_private.actor()
  AND EXISTS (SELECT 1 FROM routes WHERE id=route_id AND status='in_progress' AND driver_id=delivery_private.actor())
);
CREATE POLICY store_owner ON store_connectors FOR SELECT USING (
  delivery_private.role()='admin' OR (delivery_private.role()='retailer' AND organization_id=delivery_private.tenant())
);
CREATE POLICY store_activity_owner ON store_activity FOR SELECT USING (
  EXISTS (SELECT 1 FROM store_connectors WHERE id=connector_id)
);
