# Delivery OS

Delivery OS is a local pilot for last-mile furniture, appliance, and bulky-goods deliveries. Milestone 2 adds operational management to the bilingual workspaces. Milestone 3 adds invoices, credits, recorded payments, retailer integrations and financial reporting. The demo uses fictional records.

## Open the demo

Use Node.js 24 or newer and pnpm. Run these commands from the project directory.

```powershell
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Open [Delivery OS](http://127.0.0.1:4173). The server listens on the loopback interface by default and stores the demo in `.data/demo/`. Restarting the server keeps existing orders and routes. Press Ctrl+C in the server terminal to stop it cleanly.

For development with automatic reload, run `pnpm dev` and open the same address. Use one server process per data directory. Copy `.env.example` to `.env` if you need a different port, data directory, or private HTTPS preview.

### Demo accounts

The sign-in screen has buttons that actually authenticate these fictional users. The shared demo password is `DeliveryDemo2026!`.

| Account | Email |
| --- | --- |
| Administrator | `admin@delivery.example` |
| Maison Nordique | `camille@nordique.example` |
| Atelier Relais | `jordan@atelierrelais.example` |
| Driver | `driver@delivery.example` |
| Warehouse employee | `warehouse@delivery.example` |

## Quick test

1. Sign in as **Maison Nordique**. Choose **New delivery**, enter a fictional recipient, contact, Canadian address, pickup, item, and three physical pieces. Select **Doorstep**. The estimate is **$55.00 CAD**. Choose **Create & print labels**.
2. Open **Print 4×6 labels**. The PDF opens in a new tab with one page per active piece. In the print dialog use 4 × 6-inch stock, actual size or 100% scale, and disable headers, footers, and fit-to-page. The order page also supports one-piece reprints and two labels per letter sheet. Edit the order before scheduling and verify that an existing piece keeps its ID.
3. Sign out and enter **Administrator**. Use **Dispatch → New route** to select a truck and driver. Choose a date with no existing route for either selection. The seeded driver already has sample routes for today and yesterday. Add the delivery and publish the route.
4. Sign in as **Driver** and select the new route under **Scan**. Enter each label's `PKG-…` reference or scan its QR with the camera. Choose **Load**, find the package, and confirm. In **My routes**, choose **Start route** when all pieces are loaded. Verify each piece using **Deliver** in **Scan**. Return to **My routes → Stop actions**, capture proof or enter why proof is unavailable, and confirm the delivery outcome.
5. Sign in as **Maison Nordique** again and open the order to check the delivery history. Sign in as **Atelier Relais** to check its separate delivery list. Use **FR** on any screen to switch to French.

The [Milestone 2 guide](docs/MILESTONE-2.md) walks through warehouse receiving, 4 × 6 label printing, proof, exceptions, returns, imports, tracking, and the [physical iPhone test](docs/MILESTONE-2.md#test-on-a-physical-iphone).

Use the [Milestone 3 guide](docs/MILESTONE-3.md) for billing, expenses, route targets, and account statements. The [retailer API guide](docs/RETAILER-API.md) includes sandbox credentials and webhook examples. Record physical checks separately in the [Milestone 2 acceptance checklist](docs/MILESTONE-2-PHYSICAL-ACCEPTANCE.md).

Use the [Milestone 4 guide](docs/MILESTONE-4.md) for dispatch planning, live GPS, notification simulation, store connectors, and the offline driver workflow.

Milestone 5 adds the [local business website](http://127.0.0.1:4173/business), retailer onboarding and owner settings. See the [production readiness report](docs/PRODUCTION-READINESS.md), [deployment checklist](docs/PRODUCTION-DEPLOYMENT.md) and [physical device acceptance guide](docs/PHYSICAL-DEVICE-ACCEPTANCE.md).

## Pricing

| Service | Base includes first two pieces | Extra piece |
| --- | ---: | ---: |
| Doorstep | $50 CAD | $5 CAD |
| Room of choice | $65 CAD | $5 CAD |
| White glove | $100 CAD | $10 CAD |

An administrator can override each service in **Pricing** per retailer, including the base price, included pieces, extra-piece price, date-bounded promotions, and per-order volume tiers. The highest eligible threshold applies its percentage discount after service and extra-piece prices. The server calculates prices in integer cents before taxes. Orders retain the applicable rate version. Changing quantity on the same service recalculates from the accepted rate snapshot. Changing the service takes the current rate for that service.

## Check changes

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:browser
```

The API tests use an isolated PostgreSQL database in memory. The browser suite requires installed Google Chrome. Set `DELIVERY_BROWSER_CHANNEL=msedge` to use Edge or set `DELIVERY_BROWSER_EXECUTABLE` to a custom Chromium executable. The suite uses an isolated server, a simulated camera and GPS position, and an offline reload to test synchronization.

## Modify the application

- `src/App.tsx` manages sign-in, language, and role-specific navigation.
- `src/Orders.tsx`, `src/Dispatch.tsx`, `src/Warehouse.tsx`, `src/Operations.tsx`, and `src/Settings.tsx` contain the workflows. `src/style.css` holds the monochrome theme.
- `shared/domain.ts` defines validation and data contracts. `shared/config.ts` holds the default rates and pricing calculations.
- `server/app.ts` maps HTTP endpoints. Order, dispatch, label, and authentication logic live in their own modules.
- `server/migrations/` contains versioned PostgreSQL SQL. Add a new numbered migration for schema changes after the pilot database has been created.

The project uses this local Git repository and a dependency lockfile. It needs no hosted account for development. See the [technical decisions](docs/DECISIONS.md), [pilot operations guide](docs/OPERATIONS.md), and [backlog](docs/BACKLOG.md).
