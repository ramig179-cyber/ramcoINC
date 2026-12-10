# API and database permissions audit

This is the route inventory from the application source at Milestone 5. All private browser endpoints use the checked session wrapper. Outside demo mode the wrapper accepts administrator sessions only after MFA. State-changing browser requests require same-origin JSON. The separate marketing host serves only the public business interface, its assets, profile, intake and probes. API responses carry no-store caching and an opaque request ID. No live accounts or external services were exercised.

## API access by route

| Method | Path | Required access |
| --- | --- | --- |
| GET | `/health/live` | Public health only. No account or database details |
| GET | `/health/ready` | Public health only. No account or database details |
| GET | `/api/config` | Public minimal configuration |
| GET | `/api/session` | Current account and its own sessions |
| POST | `/api/demo/login` | Demo host only, fixed fictional accounts and throttling |
| POST | `/api/login` | Password, rate limits, administrator MFA challenge outside demo |
| POST | `/api/logout` | Clears only the supplied session |
| POST | `/api/auth/mfa/enroll` | Password-issued, rate-limited MFA challenge. Enrollment also needs bootstrap secret |
| POST | `/api/auth/mfa/verify` | Password-issued, rate-limited MFA challenge. Enrollment also needs bootstrap secret |
| POST | `/api/auth/reset/request` | Public generic response, rate-limited optional delivery to recorded account email |
| POST | `/api/auth/reset/finish` | Valid one-use reset token. Revokes sessions |
| GET | `/api/auth/sessions` | Current account and its own sessions |
| DELETE | `/api/auth/sessions` | Current account and its own sessions |
| DELETE | `/api/auth/sessions/:id` | Current account and its own sessions |
| POST | `/api/accounts/:id/reset` | Administrator |
| POST | `/api/invitations/redeem` | Unexpired one-use invitation token |
| GET | `/api/accounts` | Administrator |
| GET | `/api/audit` | Administrator |
| POST | `/api/invitations` | Administrator |
| PATCH | `/api/accounts/:id` | Administrator |
| PATCH | `/api/accounts/:id/role` | Administrator |
| GET | `/api/organizations` | Administrator |
| POST | `/api/organizations` | Administrator |
| POST | `/api/vehicles` | Administrator |
| GET | `/api/rates` | Administrator or owning retailer; tenant and order scope |
| PUT | `/api/rates/:id/:service` | Administrator |
| GET | `/api/orders` | Administrator or owning retailer; tenant and order scope |
| GET | `/api/orders/events` | Administrator or owning retailer; tenant and order scope |
| POST | `/api/orders` | Administrator or owning retailer; tenant and order scope |
| GET | `/api/orders/:id` | Administrator or owning retailer; tenant and order scope |
| PATCH | `/api/orders/:id` | Administrator or owning retailer; tenant and order scope |
| GET | `/api/orders/:id/labels.pdf` | Administrator or owning retailer; tenant and order scope |
| GET | `/api/dispatch-options` | Administrator |
| GET | `/api/routes` | Administrator or assigned driver |
| POST | `/api/routes` | Administrator |
| POST | `/api/routes/:id/stops` | Administrator |
| DELETE | `/api/routes/:id/stops/:order` | Administrator |
| PATCH | `/api/routes/:id/stops/:stop` | Administrator |
| POST | `/api/routes/:id/stops/:stop/move` | Administrator |
| POST | `/api/routes/:id/publish` | Administrator |
| POST | `/api/routes/:id/start` | Assigned driver. Active route required where applicable |
| POST | `/api/routes/:id/release` | Administrator |
| POST | `/api/routes/:id/scan/preview` | Assigned driver. Active route required where applicable |
| POST | `/api/routes/:id/scan` | Assigned driver. Active route required where applicable |
| POST | `/api/routes/:id/stops/:order/attempt` | Assigned driver. Active route required where applicable |
| POST | `/api/routes/:id/stops/:order/exception` | Administrator or assigned driver. Driver route-state checks apply |
| POST | `/api/routes/:id/stops/:order/charge` | Assigned driver. Active route required where applicable |
| GET | `/api/warehouse` | Administrator or warehouse employee, operational inventory only |
| GET | `/api/warehouse/lookups` | Administrator or warehouse employee, operational inventory only |
| POST | `/api/warehouse/locations` | Administrator |
| POST | `/api/warehouse/preview` | Administrator or warehouse employee, operational inventory only |
| POST | `/api/warehouse/movements` | Administrator or warehouse employee, operational inventory only |
| GET | `/api/warehouse/packages/:id/movements` | Administrator or warehouse employee, operational inventory only |
| GET | `/api/orders/:id/operations` | Administrator or owning retailer; tenant and order scope |
| GET | `/api/proofs/:id` | Administrator, owning retailer or assigned driver via record scope |
| POST | `/api/orders/:id/returns` | Administrator or owning retailer; tenant and order scope |
| GET | `/api/returns` | Administrator, warehouse employee or owning retailer |
| PATCH | `/api/returns/:id` | Administrator |
| GET | `/api/exceptions` | Administrator |
| POST | `/api/orders/:id/exception` | Administrator |
| PATCH | `/api/exceptions/:id` | Administrator |
| PATCH | `/api/charges/:id` | Administrator |
| PATCH | `/api/orders/:id/status` | Administrator |
| POST | `/api/orders/:id/tracking` | Administrator or owning retailer; tenant and order scope |
| DELETE | `/api/orders/:id/tracking` | Administrator or owning retailer; tenant and order scope |
| POST | `/api/tracking/lookup` | Private order token, rate limited; published date for response |
| GET | `/api/imports` | Administrator or owning retailer; import ownership and replay checks |
| GET | `/api/imports/template.xlsx` | Administrator or owning retailer; import ownership and replay checks |
| POST | `/api/imports/preview` | Administrator or owning retailer; import ownership and replay checks |
| POST | `/api/imports/:id/confirm` | Administrator or owning retailer; import ownership and replay checks |
| GET | `/api/search` | Administrator |
| GET | `/api/commercial/lookups` | Finance or administrator |
| GET | `/api/commercial/settings` | Finance or administrator |
| PUT | `/api/commercial/settings` | Administrator |
| GET | `/api/commercial/retailers/:id` | Finance or administrator |
| PUT | `/api/commercial/retailers/:id` | Finance or administrator |
| PUT | `/api/commercial/retailers/:id/charges` | Finance or administrator |
| DELETE | `/api/commercial/retailers/:id/charges/:kind` | Finance or administrator |
| GET | `/api/commercial/charges/:id/suggested` | Finance or administrator |
| GET | `/api/commercial/overview` | Finance or administrator |
| GET | `/api/commercial/overview.csv` | Finance or administrator |
| GET | `/api/commercial/routes/:id` | Finance or administrator |
| PUT | `/api/commercial/routes/:id` | Finance or administrator |
| GET | `/api/commercial/expenses` | Finance or administrator |
| POST | `/api/commercial/expenses` | Finance or administrator |
| GET | `/api/commercial/expenses/:id/receipt` | Finance or administrator |
| PATCH | `/api/commercial/expenses/:id/void` | Finance or administrator |
| PATCH | `/api/commercial/recurring/:id/stop` | Finance or administrator |
| POST | `/api/commercial/recurring/post` | Finance or administrator |
| GET | `/api/commercial/billable` | Finance or administrator |
| POST | `/api/commercial/cycles/prepare` | Finance or administrator |
| GET | `/api/commercial/invoices` | Finance/admin or owning retailer. Retailer sees issued records |
| POST | `/api/commercial/invoices` | Finance or administrator |
| GET | `/api/commercial/invoices/:id` | Finance/admin or owning retailer. Retailer sees issued records |
| PATCH | `/api/commercial/invoices/:id` | Finance or administrator |
| GET | `/api/commercial/invoices/:id/document.pdf` | Finance/admin or owning retailer. Retailer sees issued records |
| POST | `/api/commercial/invoices/:id/credits` | Finance or administrator |
| POST | `/api/commercial/invoices/:id/payments` | Finance or administrator |
| GET | `/api/commercial/statements/:id` | Finance/admin or owning retailer. Retailer sees issued records |
| GET | `/api/commercial/statements/:id/statement.csv` | Finance/admin or owning retailer. Retailer sees issued records |
| GET | `/api/commercial/audit` | Finance or administrator |
| GET | `/api/planning/catalog` | Administrator |
| GET | `/api/planning/groups` | Administrator |
| PUT | `/api/planning/vehicles/:id` | Administrator |
| POST | `/api/planning/warehouses` | Administrator |
| PUT | `/api/planning/warehouses/:id` | Administrator |
| POST | `/api/planning/zones` | Administrator |
| PUT | `/api/planning/zones/:id` | Administrator |
| GET | `/api/planning/orders/:id` | Administrator |
| PUT | `/api/planning/orders/:id` | Administrator |
| POST | `/api/routes/:id/plan` | Administrator |
| GET | `/api/routes/:id/plan` | Administrator |
| POST | `/api/routes/:id/plan/approve` | Administrator |
| GET | `/api/gps/settings` | Administrator or driver |
| PUT | `/api/gps/settings` | Administrator |
| GET | `/api/gps/active` | Administrator |
| POST | `/api/routes/:id/location` | Assigned driver. Active route required where applicable |
| DELETE | `/api/routes/:id/location` | Assigned driver. Active route required where applicable |
| POST | `/api/tracking/respond` | Private order token, rate limited; published date for response |
| GET | `/api/automation/notifications/:id/preferences` | Administrator or owning retailer |
| PUT | `/api/automation/notifications/:id/preferences` | Administrator or owning retailer |
| GET | `/api/automation/templates` | Administrator. Manual simulation additionally requires demo |
| PUT | `/api/automation/templates` | Administrator. Manual simulation additionally requires demo |
| GET | `/api/automation/history` | Administrator. Manual simulation additionally requires demo |
| POST | `/api/automation/simulate` | Administrator. Manual simulation additionally requires demo |
| GET | `/api/integrations/guide` | Administrator or owning retailer |
| GET | `/api/integrations/stores` | Admin selects tenant or retailer owns tenant. Simulation also requires demo |
| POST | `/api/integrations/stores` | Admin selects tenant or retailer owns tenant. Simulation also requires demo |
| PUT | `/api/integrations/stores/:id` | Admin selects tenant or retailer owns tenant. Simulation also requires demo |
| DELETE | `/api/integrations/stores/:id` | Admin selects tenant or retailer owns tenant. Simulation also requires demo |
| POST | `/api/integrations/stores/:id/simulate` | Admin selects tenant or retailer owns tenant. Simulation also requires demo |
| POST | `/api/sandbox/stores/:provider/:id` | Demo only, exact store source/topic and signed raw request |
| GET | `/api/integrations/keys` | Administrator or owning retailer |
| POST | `/api/integrations/keys` | Owning retailer only |
| DELETE | `/api/integrations/keys/:id` | Administrator or owning retailer |
| GET | `/api/integrations/webhooks` | Administrator or owning retailer |
| POST | `/api/integrations/webhooks` | Owning retailer only |
| DELETE | `/api/integrations/webhooks/:id` | Administrator or owning retailer |
| GET | `/api/integrations/webhooks/:id/log` | Administrator or owning retailer |
| POST | `/api/integrations/webhooks/:id/test` | Administrator or owning retailer |
| POST | `/api/integrations/deliveries/:id/retry` | Administrator or owning retailer |
| POST | `/api/v1/orders` | Bearer orders:write, owning retailer, idempotent |
| GET | `/api/v1/orders/:id` | Bearer orders:read, owning retailer |
| GET | `/api/v1/orders/:id/labels.pdf` | Bearer labels:read, owning retailer |
| POST | `/api/v1/orders/:id/tracking` | Bearer tracking:read, owning retailer |
| GET | `/api/public/profile` | Public minimal configuration |
| POST | `/api/public/inquiries` | Public intake, validation, consent, rate limit and launch setting |
| GET | `/api/system/settings` | Administrator |
| PUT | `/api/system/business` | Administrator |
| PUT | `/api/system/services/:service` | Administrator |
| PUT | `/api/system/default-rates/:service` | Administrator |
| GET | `/api/system/inquiries` | Administrator |
| PATCH | `/api/system/inquiries/:id` | Administrator |
| PUT | `/api/system/retention` | Administrator |
| POST | `/api/system/retention/run` | Administrator |
| POST | `/api/system/retention/hold` | Administrator |
| GET | `/api/retailer/profile` | Retailer self-service, organization-scoped RLS |
| PUT | `/api/retailer/profile` | Retailer self-service, organization-scoped RLS |
| POST | `/api/retailer/pickups` | Retailer self-service, organization-scoped RLS |
| PUT | `/api/retailer/pickups/:id` | Retailer self-service, organization-scoped RLS |

The application shell has routes for the workspace, invite and reset screens, marketing pages and private tracking. The invite, reset and tracking pages validate their tokens through the corresponding API. Bearer routes return only the scoped order information. Public status queries and lead requests are rate limited. Administrative actions are authorized on the server, independent of navigation visibility.

## Database privileges and retention

| Data or role | Data boundary |
| --- | --- |
| Host database account | Trusted application backend. Performs identity, migration-independent jobs and explicit administrative operations. Use private networking and an isolated database. Review the production owner's provider-specific grants and credentials before launch. |
| `delivery_app` | Non-login role with transaction-local actor, role and retailer settings. The backend selects it for scoped operations. Application clients never connect to PostgreSQL directly. |
| Organizations, orders, items and packages | Order filters, RLS and foreign-key-bound package access. Drivers are scoped to assigned work. Warehouse data access is limited by applicable custody and workflow policies. |
| Returns, imports, proof and tracking records | Policies bind proof and order history to the underlying order. Tracking uses an opaque token hash and serves a small order-specific projection. File access is authenticated and disables caching. |
| Finance | Billing settings, expenses and audit are finance/admin operations. Retailer invoice, credit, payment and statement reads are scoped to their organization and issued records. Database constraints and triggers protect historical ledger entries. |
| GPS and routing | Dispatch controls plans. Drivers share only on their own active route. The location table protects raw coordinates. Public tracking receives an ETA for an eligible order, without exposing the driver or other stops. |
| Integration | Bearer key hashes, scopes and tenant binding. Webhook and connector records follow the organization. Signing material is excluded from retailer-readable SQL projections. Signed store ingress stays in the demo sandbox. |
| Identities and jobs | Secrets, login challenges, reset tokens, security event counters and jobs use trusted backend tables without grants to the application role. Authenticator keys and pending account mail are sealed using an environment key. |
| Onboarding and settings | TCP/HTTP identity checks protect public intake decisions. Retailer profiles and pickup records also enforce SQL row policies. Default rate and service writes require an administrator. |
| Retention | Operator-selected age rules and explicit execution for proof files, expired tokens, reviewed leads, security events and terminal-order contact redaction. Holds exclude order contact details, proof and tracking links. Orders, identifiers, financial records and audit events remain available. |

## Review still required

- Validate managed PostgreSQL grants, proxy-network trust and secret rotation on the approved staging account. The application has a trusted backend principal for server-owned transactions. Evaluate further privilege separation and managed backup identities.
- Review historical PII in existing edit events, imports, exception notes and backup copies. New order edit events record changed field names and prices, without copying address, phone or instructions into new audit details. Individual information requests require an approved workflow across those historical copies and any billing-related records.
- Review malware controls for uploaded proof and receipts, threat modeling, rate-limit abuse, perimeter headers, phishing-resistant owner MFA, backup-key custody and retention. This source audit and regression suite are separate from independent security acceptance and legal review.
