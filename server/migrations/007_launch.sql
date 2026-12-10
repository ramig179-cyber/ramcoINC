ALTER TABLE sessions ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE;
ALTER TABLE instance_mode ADD COLUMN app_environment text CHECK (app_environment IN ('development','test','staging','production'));
ALTER TABLE sessions ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE sessions ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE sessions ADD COLUMN mfa_verified boolean NOT NULL DEFAULT false;
CREATE INDEX session_account ON sessions(account_id);
ALTER TABLE accounts ADD COLUMN credential_version integer NOT NULL DEFAULT 1;
CREATE TABLE admin_authenticators (
  account_id uuid PRIMARY KEY REFERENCES accounts(id), sealed_secret text NOT NULL,
  last_step bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE own_mfa_challenges (
  token_hash text PRIMARY KEY, account_id uuid NOT NULL REFERENCES accounts(id),
  credential_version integer NOT NULL, expires_at timestamptz NOT NULL, failures integer NOT NULL DEFAULT 0,
  pending_secret text
);
CREATE TABLE admin_recovery_codes (
  account_id uuid NOT NULL REFERENCES accounts(id), code_hash text NOT NULL, used_at timestamptz,
  PRIMARY KEY(account_id,code_hash)
);
CREATE TABLE password_resets (
  token_hash text PRIMARY KEY, account_id uuid NOT NULL REFERENCES accounts(id), created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL, used_at timestamptz
);
CREATE INDEX resets_account ON password_resets(account_id);
CREATE TABLE auth_mail (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payload text, attempts integer NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sent','failed')),
  next_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE security_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, kind text NOT NULL, account_id uuid REFERENCES accounts(id),
  fingerprint text, request_id uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX security_recent ON security_events(created_at DESC);
CREATE INDEX security_rate ON security_events(kind,fingerprint,created_at DESC);
CREATE TABLE launch_job_health (
  name text PRIMARY KEY, failures integer NOT NULL DEFAULT 0,
  last_success timestamptz, next_attempt timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE launch_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton), public_profile jsonb NOT NULL DEFAULT '{}',
  retention jsonb NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO launch_settings DEFAULT VALUES;
CREATE TABLE launch_default_rates (
  service text PRIMARY KEY CHECK (service IN ('doorstep','room','white_glove')),
  version integer NOT NULL CHECK (version>0), base_cents integer NOT NULL, included_pieces integer NOT NULL, extra_cents integer NOT NULL,
  promotion jsonb, volume_tiers jsonb NOT NULL
);
CREATE TABLE launch_services (
  service text PRIMARY KEY CHECK (service IN ('doorstep','room','white_glove')),
  active boolean NOT NULL, profile jsonb NOT NULL
);
CREATE TABLE retailer_profiles (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id), profile jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE retailer_pickup_sites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id), profile jsonb NOT NULL,
  active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pickup_sites_tenant ON retailer_pickup_sites(organization_id,active);
CREATE TABLE launch_inquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text NOT NULL CHECK (kind IN ('quote','partner')),
  profile jsonb NOT NULL, state text NOT NULL DEFAULT 'new' CHECK (state IN ('new','contacted','approved','closed')),
  organization_id uuid REFERENCES organizations(id), created_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES accounts(id), decided_at timestamptz
);
CREATE INDEX launch_inquiries_state ON launch_inquiries(state,created_at);
CREATE TABLE privacy_holds (
  order_id uuid PRIMARY KEY REFERENCES orders(id), reason text NOT NULL, created_by uuid NOT NULL REFERENCES accounts(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE privacy_actions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor_id uuid NOT NULL REFERENCES accounts(id),
  kind text NOT NULL, items integer NOT NULL, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX delivery_privacy_candidate ON orders(updated_at,id) WHERE status IN ('delivered','partial','failed');
ALTER TABLE orders ADD COLUMN contact_redacted_at timestamptz;
ALTER TABLE orders DROP CONSTRAINT orders_check;
ALTER TABLE orders ADD CONSTRAINT order_contact_required CHECK (contact_redacted_at IS NOT NULL OR phone<>'' OR email<>'');

ALTER TABLE launch_default_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE launch_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE retailer_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE retailer_pickup_sites ENABLE ROW LEVEL SECURITY;
GRANT SELECT,INSERT,UPDATE ON launch_default_rates,launch_services,retailer_profiles,retailer_pickup_sites TO delivery_app;
CREATE POLICY launch_rates_read ON launch_default_rates FOR SELECT USING (delivery_private.role() IN ('admin','retailer'));
CREATE POLICY launch_rates_admin ON launch_default_rates FOR ALL USING (delivery_private.role()='admin') WITH CHECK (delivery_private.role()='admin');
CREATE POLICY launch_service_read ON launch_services FOR SELECT USING (true);
CREATE POLICY launch_service_admin ON launch_services FOR ALL USING (delivery_private.role()='admin') WITH CHECK (delivery_private.role()='admin');
CREATE POLICY retailer_profile_scope ON retailer_profiles FOR ALL USING (
  delivery_private.role()='admin' OR (delivery_private.role()='retailer' AND organization_id=delivery_private.tenant())
) WITH CHECK (
  delivery_private.role()='admin' OR (delivery_private.role()='retailer' AND organization_id=delivery_private.tenant())
);
CREATE POLICY pickup_site_scope ON retailer_pickup_sites FOR ALL USING (
  delivery_private.role()='admin' OR (delivery_private.role()='retailer' AND organization_id=delivery_private.tenant())
) WITH CHECK (
  delivery_private.role()='admin' OR (delivery_private.role()='retailer' AND organization_id=delivery_private.tenant())
);

CREATE FUNCTION delivery_private.retailer_launch_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := delivery_private.actor();
BEGIN
  IF actor IS NOT NULL AND delivery_private.role()='retailer' THEN
    INSERT INTO public.admin_events(actor_id,kind,details) VALUES (actor,
      CASE WHEN TG_TABLE_NAME='retailer_profiles' THEN 'retailer_profile_changed' ELSE 'retailer_pickup_changed' END,
      jsonb_build_object('organization',NEW.organization_id));
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION delivery_private.retailer_launch_audit() FROM PUBLIC;
CREATE TRIGGER retailer_profile_audit AFTER INSERT OR UPDATE ON retailer_profiles
  FOR EACH ROW EXECUTE FUNCTION delivery_private.retailer_launch_audit();
CREATE TRIGGER retailer_pickup_audit AFTER INSERT OR UPDATE ON retailer_pickup_sites
  FOR EACH ROW EXECUTE FUNCTION delivery_private.retailer_launch_audit();
