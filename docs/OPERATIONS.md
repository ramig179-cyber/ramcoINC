# Pilot operations

## Local backup and rollback

1. Stop Delivery OS with Ctrl+C and wait for the server process to exit.
2. Copy the entire configured data directory to a business-controlled backup location. Protect any backup as carefully as the database.
3. For a restore drill, copy the backup into a separate directory and start the same application version with `DATA_DIR` pointing to the copy and a different `PORT`. Verify sign-in, a known order and its labels, and a known published route.
4. For an application rollback involving migrations, restore the pre-change database copy alongside the previous code and lockfile. Keep the newer directory available until the restored version is checked.

The sample database uses fictional records. Use the approved storage, retention, backup, and access procedures for any later environment with live data.

## HTTP API used by the application

Routes below use the `/api` prefix. Reads return JSON except for labels. Writes require a JSON body and authenticate via the same-origin session cookie. Invalid inputs return an error code and applicable field paths.

| Resource | Methods and paths | Access |
| --- | --- | --- |
| Sessions | `POST /login`, `GET /session`, `POST /logout` | Sign-in or active session as applicable |
| Orders | `GET /orders?q=`, `POST /orders`, `GET /orders/:id`, `PATCH /orders/:id` | Admin or own retailer |
| Labels | `GET /orders/:id/labels.pdf?lang=en&piece=&paper=` | Admin or own retailer |
| Rates | `GET /rates?organization=`, `PUT /rates/:id/:service` | Admin reads/writes, retailer reads its own |
| Routes | `GET /routes`, `POST /routes`, `GET /dispatch-options` | Admin, assigned driver reads routes |
| Stops | `POST /routes/:id/stops`, `PATCH /routes/:id/stops/:stop`, `DELETE /routes/:id/stops/:order` | Admin |
| Route actions | `POST /routes/:id/publish`, `POST /routes/:id/start` | Admin publish, assigned driver start |
| Scanning | `POST /routes/:id/scan/preview`, `POST /routes/:id/scan` | Assigned driver |
| Stop activity | `POST /routes/:id/stops/:order/attempt`, `/exception`, `/charge` | Assigned driver |
| Warehouse | `GET /warehouse`, `GET /warehouse/lookups`, `POST /warehouse/preview`, `POST /warehouse/movements`, `GET /warehouse/packages/:id/movements` | Admin or warehouse |
| Warehouse locations | `POST /warehouse/locations` | Admin |
| Proof and status | `GET /orders/:id/operations`, `GET /proofs/:id`, `GET /orders/events` | Admin or own retailer, assigned driver can retrieve proof |
| Returns | `POST /orders/:id/returns`, `GET /returns`, `PATCH /returns/:id` | Admin or own retailer, warehouse reads fulfillment queue, admin reviews |
| Reviews and recovery | `GET /exceptions`, `PATCH /exceptions/:id`, `PATCH /charges/:id`, `PATCH /orders/:id/status`, `POST /routes/:id/release`, `GET /audit` | Admin |
| Tracking | `POST /orders/:id/tracking`, `DELETE /orders/:id/tracking`, `POST /tracking/lookup` | Admin or own retailer manages links, public lookup requires valid opaque token |
| Imports | `GET /imports/template.xlsx`, `GET /imports`, `POST /imports/preview`, `POST /imports/:id/confirm` | Admin or own retailer |
| Access | `GET /accounts`, `PATCH /accounts/:id`, `POST /invitations`, `POST /invitations/redeem` | Admin or valid live invitation for redemption |
| Setup | `GET /organizations`, `POST /organizations`, `POST /vehicles` | Admin |

## Before production

Keep this build on localhost or a private HTTPS pilot. Confirm the business-owned repository and hosting, approved retention and privacy procedures, tax treatment, privileged MFA, backups and restore evidence, device and printer results, and a separate staging environment before using real customer records.
