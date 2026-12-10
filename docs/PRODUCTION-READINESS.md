# Delivery OS production readiness report

## Milestones 1–4 audit

| Milestone | Working in the local pilot | Incomplete, simulated or unverified |
| --- | --- | --- |
| 1 · Core delivery | Roles, bilingual workspaces, orders and price versions, package identifiers, QR codes, label PDF, manual dispatch and retailer-specific promotions and discounts | Actual phone camera and 4×6 thermal hardware require a physical acceptance run. |
| 2 · Operations | Warehouse receiving, storage, truck loading, direct delivery, attempts, proof, exceptions, returns, Excel preview and import, audit history and token-protected tracking | Phone capture, touch gestures, device permission recovery and printer output were exercised through browser automation or still need device validation. |
| 3 · Commercial | Reporting and CSV, draft-to-issued billing, itemization, tax settings, expenses, route profitability, credits and manually recorded partial or full payments | Live tax settings and invoice wording require owner and accounting review. Online payments remain outside the current commercial pilot. |
| 4 · Automation | Planning with zones and capacities, dispatcher approval, manual sequencing, multi-warehouse inventory, foreground GPS, private ETA and responses, same-tab offline proof and scan sync | Local routing is approximate. Email, SMS and store connectors can run in simulation. Road routing, live store onboarding, provider acknowledgements and continuous background GPS remain unvalidated or future work. |

The baseline passed 18 API and three browser workflows before edits. The Git checkpoint is `checkpoint/milestone-4` at `d1c1ff1`. The stopped development database backup is `.data/backups/demo-before-milestone-5-20261210-174518/`. All 1,284 source files matched their backup checksums. The migration rehearsal matched the original column values across 59 tables. The saved development database contains existing accounts, orders, package identifiers, inventory movements and delivery history.

## 1. Implemented and locally verified

- Administrator TOTP, rate-limited verification, replay rejection, single-use recovery codes, secure session cookies, idle and absolute session limits, session revocation and short-lived password reset. The first owner enrollment requires an independent bootstrap token. Production refuses demo account shortcuts and an embedded demo database.
- Bilingual public business site with configurable brand, logo, contact details, hours, service information and coverage. The site accepts quote and partner requests in enabled environments, links to private tracking and retailer login, and sends new requests to the owner’s approval inbox.
- Retailer approval creates an organization and a 48-hour single-use invitation. The retailer can maintain its business and pickup details, use a saved pickup in an order and follow the in-app Excel, labels and tracking tutorial. Admin settings provide editable service names and availability, default rates and shortcuts to existing individual pricing, taxes, terms, notification templates, employee access, zones, warehouse locations, truck capacities and profitability targets.
- HTTPS and environment controls, PostgreSQL migration and runtime paths, health probes, structured logs, a job retry schedule and protected operations status. Retention controls support preview and reasoned execution. Aged terminal-order contact information and proof can be removed after review, with legal holds and open operational records respected. Order identifiers, prices, billing and audit history remain available.
- Installable PWA assets and app-shell caching, native QR detection where available and the existing decoder as fallback, and resumable proof submission with a per-attempt identifier. API checks verify 288 × 432 point label pages, equivalent to 4 × 6 inches at actual size.

## 2. Physical device testing

Run the [physical iPhone, Android and thermal checklist](PHYSICAL-DEVICE-ACCEPTANCE.md). Browser tests use phone-sized Chromium viewports, simulated GPS and camera, an offline refresh and a queued photo, signature and exception. Physical Safari and Android Chrome installation, low-light camera reliability, photo rotation, touch interactions, connectivity changes and thermal output still require a device owner.

## 3. External credentials and infrastructure

An approved cloud/managed database account, domains and certificates, an owner secret vault, separate backup storage and monitoring destinations are needed. Configure and verify the account-email relay for self-service reset. Delivery email/SMS, an OSRM road router and approved Shopify or WooCommerce credentials are independent. Live store registration, provisioning and acceptance remain future work. The [deployment checklist](PRODUCTION-DEPLOYMENT.md) includes hosting estimates, secrets, managed migrations, backup, restoration and rollback.

## 4. Simulations in the preview

The local preview serves fictional customer and retailer accounts. It uses a geographic routing approximation, sandbox store webhooks and simulation for delivery messages. Automated proof and GPS events use generated files and coordinates. The isolated PostgreSQL fixture used local TLS and fictional accounts. It did not connect to any commercial cloud account.

## 5. Security and reliability concerns

The [security access audit](SECURITY-ACCESS.md) records every registered API route and its authorization boundary. Local checks cover tenant denial, production admin MFA, token replay, expired sessions, password reset revocation, the public host boundary and legal holds. Production package advisory scan reported zero known production advisories at the time of testing. External scanning and ongoing advisory monitoring still need an owner.

Delivery OS still uses a trusted server-side database role for jobs and authentication. Review managed runtime grants, ingress proxy trust, encryption at rest and protected exports. Add operational alert ownership and independent security acceptance. TOTP is susceptible to phishing. Uploads use existing validation and scope, and a malware-scanning and incident-response process should be approved before use with real data.

Ask Québec privacy counsel to review the data inventory, governance and retention schedule including GPS and proof, appropriate authorization or notice, access and correction requests, historical copies in imports or old audit notes, backup deletion schedules, the public privacy notice, and the privacy officer’s contact details. Review a privacy impact assessment for this system and any communication outside Québec, plus processor contracts and notification procedures for serious incidents. Obtain accounting review of tax configuration and financial record retention. [Commission d’accès à l’information on Law 25](https://www.cai.gouv.qc.ca/protection-renseignements-personnels/sujets-et-domaines-dinteret/principaux-changements-loi-25) · [Retention and destruction](https://www.cai.gouv.qc.ca/protection-renseignements-personnels/information-entreprises-privees/conservation-destruction-renseignements-personnels) · [Confidentiality incidents](https://www.cai.gouv.qc.ca/protection-renseignements-personnels/information-entreprises-privees/incidents-confidentialite-mesures-securite-entreprises)

## 6. Launch blockers

1. Owner approval for spend and provisioning, plus approved hosting region, TLS, privacy notices, retention and legal/security review.
2. Staging acceptance against the chosen managed PostgreSQL provider. The local native PostgreSQL rehearsal verified strict TLS, seven migrations, retailer isolation and encrypted logical backup/restore. Run the same procedure with provider service identities, restore a provider backup to a fresh staging instance, and rehearse app rollback without losing writes.
3. Physical phone and thermal-printer sign-off. Confirm offline recovery on the devices drivers will use.
4. External email onboarding for real reset mail, and validation of optional delivery notifications, OSRM and retailer connectors if required at launch. Owner-assisted links are available for verified account recovery.
5. Confirm production limits and escalation ownership. Local load testing exercised five active routes, 60 deliveries and 210 packages with simultaneous reads from five drivers and two retailers. The dispatcher listed at least 50 routes. Benchmark the hosted environment before setting service guarantees.

## Test record

Final local acceptance passed lint, type checks, the production build, 22 automated tests, four browser workflows and the separate native PostgreSQL integration test. The 4×6 English and French label samples were rendered and inspected for legibility and QR clearance. The final local performance run measured 47 ms for five concurrent previews, 2.82 s for approvals, publishing, 210 scans and departures, and 86 ms for five driver and two retailer reads. These are fixture timings.

The native managed-path rehearsal uses `pnpm test:postgres` with a TLS-enabled test cluster, `TEST_POSTGRES_URL_FILE`, the fixture CA and compatible `pg_dump` and `pg_restore` on PATH. It creates two test databases on the supplied cluster and removes only those generated databases. The embedded recovery test forcibly terminates a fixture process, confirms recovery of a committed row, rejects a damaged archive and restores into a new directory.
