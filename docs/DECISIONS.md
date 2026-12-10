# Technical decisions

## Local pilot storage

Delivery OS uses React, TypeScript, Express, and PGlite, which runs PostgreSQL locally and persists the database in a filesystem directory. This supports a repeatable preview without cloud credentials. The SQL migrations, application roles, and database constraints are in the repository. Run a single server instance per data directory. Before a multi-instance or hosted pilot, evaluate a business-owned PostgreSQL service such as Supabase, port the database adapter, and retest RLS on the target.

## Sign-in and authorization

The local server uses scrypt password hashes, hashed 12-hour session tokens in HttpOnly SameSite cookies, and single-use invitations with a 48-hour expiry. Deactivation revokes sessions. Origin and host checks restrict browser writes and loopback requests. HTTPS mode adds Secure cookies and HSTS. Every operational transaction takes its actor and tenant from the authenticated database session and switches to a restricted PostgreSQL role so tenant policies apply to the SQL itself.

The pilot has one role and one optional retailer membership per account. Each role has the following access.

| Role | Pilot access |
| --- | --- |
| Administrator | All pilot orders, routes, rates, retailers, trucks, and invitations. Account deactivation is confirmed and audited. |
| Retailer | Create and edit eligible orders in its organization. Read its status, package records, history, estimates, and printable PDFs. |
| Driver | Read published assigned routes and their operational stop data. Preview authorized packages and confirm pickup, load, or delivery. |
| Warehouse | View expected and stored inventory, receive and move packages, verify loading, report missing or damaged pieces, and receive returns. |

## Workflow and pricing

An order submission atomically records order details, one billable item group, physical packages, and events. A client request ID prevents duplicate submissions. Order edits use optimistic version checks and preserve existing active QR identities. Reducing piece count voids removed pieces and preserves the audit trail. Administrators may edit draft-route deliveries. Published assignments lock edits for the pilot. Drivers must load all pieces before starting a route, and delivery completion is derived from package outcomes. Unique operation IDs and checked state transitions protect against duplicate scan events.

Default prices come from `shared/config.ts`. Retailer overrides are versioned by service. A promotion is effective on its configured Toronto calendar dates, inclusive. Volume tiers use the current order's billable pieces. Monthly or contract-volume qualification is a future pricing rule. Estimates are in CAD before taxes.

## Labels and camera

4 × 6 PDFs draw a real QR module matrix as vectors with a blank quiet zone. Each QR holds a high-entropy opaque piece code. It contains no customer name, street address, or contact data. Labels display the retailer, piece and order references, locality, postal code, service, and entered handling instructions. The driver uses browser camera capture and a QR decoder or enters a readable piece reference. Both paths require server lookup and explicit confirmation.

## Operational records

The new migration extends package statuses and adds custody locations. The same transaction updates the package, records a uniquely keyed movement, and appends an order event. A direct order can load without receiving. A warehouse order needs recorded custody before loading. An administrator can authorize departure with missing pieces using a recorded reason.

Drivers verify individual pieces and confirm the stop outcome separately. The database allows proof reads for an assigned driver, an administrator, or the owning retailer. An online authorization check precedes every proof response. The offline queue keeps only scan inputs in IndexedDB, bound to the signed-in account, and clears them after acknowledged or reviewed synchronization.

Retailer updates use a tenant-scoped event stream with polling as a fallback. Tracking links carry a high-entropy token in the URL fragment. The public lookup uses the token hash and returns only the order reference, status, date, window, and public status events. Operational status changes stage held notification records for later integration.
