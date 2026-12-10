ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE memberships ADD CHECK (role IN ('admin','retailer','driver','warehouse','finance'));
ALTER TABLE invitations DROP CONSTRAINT invitations_role_check;
ALTER TABLE invitations ADD CHECK (role IN ('retailer','driver','warehouse','finance'));
ALTER TABLE charge_proposals DROP CONSTRAINT charge_proposals_kind_check;
ALTER TABLE charge_proposals ADD CHECK (kind IN ('waiting','stairs','additional_item','failed_delivery','return','exchange','oversized','distance','storage','warehouse_handling','other'));

CREATE FUNCTION delivery_private.financial_staff() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT delivery_private.role() IN ('admin','finance')
$$;
CREATE POLICY finance_orders ON orders FOR SELECT USING (delivery_private.role() = 'finance');
CREATE POLICY finance_routes ON routes FOR SELECT USING (delivery_private.role() = 'finance');
CREATE POLICY finance_charges ON charge_proposals FOR SELECT USING (delivery_private.role() = 'finance');

CREATE TABLE commercial_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  seller_name text NOT NULL DEFAULT 'Delivery OS',
  seller_address text NOT NULL DEFAULT '',
  gst_number text NOT NULL DEFAULT '',
  qst_number text NOT NULL DEFAULT '',
  gst_milli_percent integer NOT NULL DEFAULT 0 CHECK (gst_milli_percent BETWEEN 0 AND 100000),
  qst_milli_percent integer NOT NULL DEFAULT 0 CHECK (qst_milli_percent BETWEEN 0 AND 100000),
  revenue_target_cents integer NOT NULL DEFAULT 0 CHECK (revenue_target_cents >= 0),
  route_target_cents integer NOT NULL DEFAULT 0 CHECK (route_target_cents >= 0),
  margin_target_bps integer NOT NULL DEFAULT 0 CHECK (margin_target_bps BETWEEN 0 AND 10000),
  driver_hour_cents integer NOT NULL DEFAULT 0 CHECK (driver_hour_cents >= 0),
  helper_hour_cents integer NOT NULL DEFAULT 0 CHECK (helper_hour_cents >= 0),
  vehicle_hour_cents integer NOT NULL DEFAULT 0 CHECK (vehicle_hour_cents >= 0),
  vehicle_day_cents integer NOT NULL DEFAULT 0 CHECK (vehicle_day_cents >= 0),
  next_invoice integer NOT NULL DEFAULT 1 CHECK (next_invoice > 0),
  next_credit integer NOT NULL DEFAULT 1 CHECK (next_credit > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO commercial_settings DEFAULT VALUES;

CREATE TABLE retailer_billing (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id),
  billing_name text NOT NULL DEFAULT '',
  billing_address text NOT NULL DEFAULT '',
  cadence text NOT NULL DEFAULT 'monthly' CHECK (cadence IN ('weekly','biweekly','monthly','custom')),
  interval_days integer NOT NULL DEFAULT 30 CHECK (interval_days BETWEEN 1 AND 366),
  anchor_date date NOT NULL DEFAULT CURRENT_DATE,
  drafted_through date,
  terms_days integer NOT NULL DEFAULT 30 CHECK (terms_days BETWEEN 0 AND 365),
  gst_exempt boolean NOT NULL DEFAULT false,
  qst_exempt boolean NOT NULL DEFAULT false,
  automatic_drafts boolean NOT NULL DEFAULT false,
  contract_reference text NOT NULL DEFAULT '',
  contract_notes text NOT NULL DEFAULT ''
);
CREATE TABLE retailer_charge_rates (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  kind text NOT NULL CHECK (kind IN ('waiting','stairs','additional_item','failed_delivery','return','exchange','oversized','distance','storage','warehouse_handling','other')),
  unit_cents integer NOT NULL CHECK (unit_cents >= 0),
  unit_label text NOT NULL,
  PRIMARY KEY (organization_id, kind)
);

CREATE TABLE commercial_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  request_id uuid NOT NULL,
  number text UNIQUE,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','issued','canceled')),
  period_start date NOT NULL,
  period_end date NOT NULL CHECK (period_end >= period_start),
  terms_days integer NOT NULL CHECK (terms_days BETWEEN 0 AND 365),
  subtotal_cents bigint NOT NULL CHECK (subtotal_cents >= 0),
  gst_cents bigint NOT NULL CHECK (gst_cents >= 0),
  qst_cents bigint NOT NULL CHECK (qst_cents >= 0),
  total_cents bigint GENERATED ALWAYS AS (subtotal_cents + gst_cents + qst_cents) STORED,
  snapshot jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES accounts(id),
  approved_by uuid REFERENCES accounts(id),
  issued_by uuid REFERENCES accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  issue_date date,
  due_date date,
  UNIQUE (organization_id, request_id),
  CHECK ((status = 'issued') = (number IS NOT NULL AND issue_date IS NOT NULL AND due_date IS NOT NULL AND issued_by IS NOT NULL))
);
CREATE INDEX invoices_tenant_date ON commercial_invoices(organization_id, issue_date DESC);
CREATE TABLE commercial_invoice_lines (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_id uuid NOT NULL REFERENCES commercial_invoices(id),
  order_id uuid REFERENCES orders(id),
  service text,
  rate_version integer,
  kind text NOT NULL,
  title_en text NOT NULL DEFAULT '',
  title_fr text NOT NULL DEFAULT '',
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_cents bigint NOT NULL,
  amount_cents bigint GENERATED ALWAYS AS (quantity * unit_cents) STORED,
  gst_taxable boolean NOT NULL DEFAULT true,
  qst_taxable boolean NOT NULL DEFAULT true,
  order_reference text NOT NULL DEFAULT ''
);
CREATE INDEX invoice_lines_by_invoice ON commercial_invoice_lines(invoice_id, id);
CREATE TABLE commercial_invoice_sources (
  kind text NOT NULL CHECK (kind IN ('order','charge')),
  source_id uuid NOT NULL,
  order_id uuid NOT NULL REFERENCES orders(id),
  invoice_id uuid NOT NULL REFERENCES commercial_invoices(id),
  PRIMARY KEY (kind, source_id)
);
CREATE INDEX invoice_sources_by_invoice ON commercial_invoice_sources(invoice_id);

CREATE TABLE commercial_credits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES commercial_invoices(id),
  operation_id uuid NOT NULL UNIQUE,
  number text NOT NULL UNIQUE,
  reason text NOT NULL,
  subtotal_cents bigint NOT NULL CHECK (subtotal_cents > 0),
  gst_cents bigint NOT NULL CHECK (gst_cents >= 0),
  qst_cents bigint NOT NULL CHECK (qst_cents >= 0),
  total_cents bigint GENERATED ALWAYS AS (subtotal_cents + gst_cents + qst_cents) STORED,
  posted_date date NOT NULL,
  actor_id uuid NOT NULL REFERENCES accounts(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX credits_by_invoice ON commercial_credits(invoice_id, posted_date);
CREATE TABLE commercial_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES commercial_invoices(id),
  operation_id uuid NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('payment','refund')),
  method text NOT NULL CHECK (method IN ('transfer','cheque','cash','other')),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  reference text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  posted_date date NOT NULL,
  actor_id uuid NOT NULL REFERENCES accounts(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payments_by_invoice ON commercial_payments(invoice_id, posted_date);

CREATE TABLE operating_recurring (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id uuid NOT NULL UNIQUE,
  actor_id uuid NOT NULL REFERENCES accounts(id),
  category text NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  description text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('general','truck','route')),
  route_id uuid REFERENCES routes(id),
  vehicle_id uuid REFERENCES vehicles(id),
  cadence text NOT NULL CHECK (cadence IN ('daily','weekly','monthly')),
  start_date date NOT NULL,
  end_date date CHECK (end_date >= start_date),
  next_date date NOT NULL,
  active boolean NOT NULL DEFAULT true,
  CHECK ((scope = 'route') = (route_id IS NOT NULL) AND (scope = 'truck') = (vehicle_id IS NOT NULL))
);
CREATE TABLE operating_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id uuid NOT NULL UNIQUE,
  actor_id uuid NOT NULL REFERENCES accounts(id),
  category text NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  description text NOT NULL,
  expense_date date NOT NULL,
  scope text NOT NULL CHECK (scope IN ('general','truck','route')),
  route_id uuid REFERENCES routes(id),
  vehicle_id uuid REFERENCES vehicles(id),
  source_reference text,
  recurring_id uuid REFERENCES operating_recurring(id),
  voided_at timestamptz,
  void_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((scope = 'route') = (route_id IS NOT NULL) AND (scope = 'truck') = (vehicle_id IS NOT NULL)),
  UNIQUE (recurring_id, expense_date)
);
CREATE UNIQUE INDEX expense_reference_live ON operating_expenses(lower(source_reference))
  WHERE source_reference IS NOT NULL AND voided_at IS NULL;
CREATE INDEX expenses_by_date ON operating_expenses(expense_date, route_id, vehicle_id);
CREATE TABLE expense_receipts (
  expense_id uuid PRIMARY KEY REFERENCES operating_expenses(id),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','application/pdf')),
  data bytea NOT NULL CHECK (octet_length(data) BETWEEN 8 AND 2000000)
);
CREATE TABLE route_operating_inputs (
  route_id uuid PRIMARY KEY REFERENCES routes(id),
  estimated_driver_minutes integer NOT NULL DEFAULT 0 CHECK (estimated_driver_minutes >= 0),
  estimated_helper_minutes integer NOT NULL DEFAULT 0 CHECK (estimated_helper_minutes >= 0),
  actual_driver_minutes integer CHECK (actual_driver_minutes >= 0),
  actual_helper_minutes integer CHECK (actual_helper_minutes >= 0),
  estimated_vehicle_cents integer CHECK (estimated_vehicle_cents >= 0),
  actual_vehicle_cents integer CHECK (actual_vehicle_cents >= 0)
);
CREATE TABLE finance_audit (
  number bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES accounts(id),
  kind text NOT NULL,
  entity_id uuid,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION delivery_private.freeze_issued_invoice() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.status = 'issued' THEN RAISE EXCEPTION 'Issued invoices are immutable' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER freeze_issued_invoice BEFORE UPDATE OR DELETE ON commercial_invoices
  FOR EACH ROW EXECUTE FUNCTION delivery_private.freeze_issued_invoice();
CREATE FUNCTION delivery_private.invoice_line_before_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM public.commercial_invoices WHERE id = NEW.invoice_id AND status = 'draft') THEN
    RAISE EXCEPTION 'Invoice lines require a draft' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_line_before_insert BEFORE INSERT ON commercial_invoice_lines
  FOR EACH ROW EXECUTE FUNCTION delivery_private.invoice_line_before_insert();

GRANT SELECT, UPDATE ON commercial_settings TO delivery_app;
GRANT SELECT, INSERT, UPDATE ON retailer_billing, retailer_charge_rates, commercial_invoices, operating_recurring,
  operating_expenses, route_operating_inputs TO delivery_app;
GRANT SELECT, INSERT ON commercial_invoice_lines, commercial_credits, commercial_payments, expense_receipts, finance_audit TO delivery_app;
GRANT SELECT, INSERT, DELETE ON commercial_invoice_sources TO delivery_app;
GRANT DELETE ON retailer_charge_rates TO delivery_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO delivery_app;

ALTER TABLE commercial_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE retailer_billing ENABLE ROW LEVEL SECURITY;
ALTER TABLE retailer_charge_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE commercial_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE commercial_invoice_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE commercial_invoice_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE commercial_credits ENABLE ROW LEVEL SECURITY;
ALTER TABLE commercial_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE operating_recurring ENABLE ROW LEVEL SECURITY;
ALTER TABLE operating_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE route_operating_inputs ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_audit ENABLE ROW LEVEL SECURITY;

CREATE POLICY commercial_staff ON commercial_settings FOR ALL USING (delivery_private.financial_staff());
CREATE POLICY billing_staff ON retailer_billing FOR ALL USING (delivery_private.financial_staff());
CREATE POLICY charge_rates_staff ON retailer_charge_rates FOR ALL USING (delivery_private.financial_staff());
CREATE POLICY charge_rates_driver ON retailer_charge_rates FOR SELECT USING (false);
CREATE POLICY invoices_staff ON commercial_invoices FOR ALL USING (delivery_private.financial_staff());
CREATE POLICY invoices_own ON commercial_invoices FOR SELECT USING (status = 'issued' AND organization_id = delivery_private.tenant());
CREATE POLICY invoice_lines_read ON commercial_invoice_lines FOR SELECT USING (EXISTS (SELECT FROM commercial_invoices WHERE id = invoice_id));
CREATE POLICY invoice_lines_staff ON commercial_invoice_lines FOR INSERT WITH CHECK (delivery_private.financial_staff());
CREATE POLICY invoice_sources_staff ON commercial_invoice_sources FOR ALL USING (delivery_private.financial_staff());
CREATE POLICY commercial_credit_read ON commercial_credits FOR SELECT USING (EXISTS (SELECT FROM commercial_invoices WHERE id = invoice_id));
CREATE POLICY commercial_credit_write ON commercial_credits FOR INSERT WITH CHECK (delivery_private.financial_staff() AND actor_id = delivery_private.actor());
CREATE POLICY commercial_payment_read ON commercial_payments FOR SELECT USING (EXISTS (SELECT FROM commercial_invoices WHERE id = invoice_id));
CREATE POLICY commercial_payment_write ON commercial_payments FOR INSERT WITH CHECK (delivery_private.financial_staff() AND actor_id = delivery_private.actor());
CREATE POLICY operating_recurring_staff ON operating_recurring FOR ALL USING (delivery_private.financial_staff());
CREATE POLICY operating_expenses_staff ON operating_expenses FOR ALL USING (delivery_private.financial_staff());
CREATE POLICY expense_receipt_staff ON expense_receipts FOR ALL USING (delivery_private.financial_staff());
CREATE POLICY route_costs_staff ON route_operating_inputs FOR ALL USING (delivery_private.financial_staff());
CREATE POLICY financial_audit_read ON finance_audit FOR SELECT USING (delivery_private.financial_staff());
CREATE POLICY financial_audit_record ON finance_audit FOR INSERT WITH CHECK (delivery_private.financial_staff() AND actor_id = delivery_private.actor());
