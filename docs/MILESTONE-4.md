# Delivery OS Milestone 4

The private preview runs at [Delivery OS](http://127.0.0.1:4173/). Demo accounts and order examples use fictional data. The checkpoint is `checkpoint/milestone-3` at `c9379ee`. The verified development database backup is `.data/backups/demo-before-milestone-4-20261210-171016/`.

## Dispatch and warehouse setup

1. Sign in as **Administrator**, then open **Dispatch → Planning setup**. Configure a depot or warehouse, enter a geographic zone using three-character postal prefixes and a representative point, and set the truck’s interior dimensions, weight, volume, route time and allowed merchandise. Additional warehouses have their own receiving, returns and quarantine locations. In **Warehouse**, select a site to filter inventory or use its default receiving location.
2. Add exact delivery and retailer pickup coordinates when available. Use fictional addresses and coordinates for testing. Enter each package group's dimensions and weight, service times and a precise delivery window. Identically sized packages can share a row. Older orders still work without planning details. Unknown information produces warnings or incomplete figures.
3. Create a draft route on the required service date. Expand **Intelligent route planner**, select a suggested group or individual deliveries, select the depot, then preview. Dispatcher can include nearby eligible orders, see ordered stops, estimates and warnings, and use the existing arrow controls or **Reassign** for manual changes. The same group can include deliveries from different retailers.
4. Review the preview and approve the draft. Approval applies the plan but leaves the route in draft. Publish explicitly after checking the stop list. Capacity, conflicting windows and maximum route time can block plan approval. A below-target plan requires a recorded profitability override to publish. Changes to an approved sequence or planning inputs require a fresh review. Manual dispatch still works for orders without planning data.
5. Drive only from actual traffic and navigation instructions. The local routing model uses geographic distance, a distance multiplier and an assumed driving speed. Planned figures exclude unknown travel. Zone centers and missing package information are identified separately. The local selection is a heuristic for one truck at a time. It does not globally optimize fleet schedules, model axle loads or perform three-dimensional packing.

## Location sharing and private customer responses

- A driver can opt in from **My routes** on an active route. **Overview → Live truck locations** shows the last reported coordinates, accuracy and timestamp for active trucks. The administrator can set the update interval in **Notifications**. Location sharing stops on route completion, and stale locations are hidden and purged.
- The private tracking link keeps the delivery reference, status, window and its own events. Only the next eligible customer can receive a fresh ETA when GPS accuracy and exact destination data are sufficient. The customer view exposes no coordinates, other stops, driver details or fleet information.
- Customers can confirm a published delivery date or request a different date from their link. **Notifications → Delivery responses** lists their responses. Dispatch controls the actual schedule. Reschedule requests do not change it automatically.
- A trusted HTTPS origin is needed to test GPS and camera on a phone. This implementation shares GPS only while the route screen is visible. iPhone lock screen, switching apps, browser suspension and background tracking require physical validation or a native solution. [Private iPhone setup](MILESTONE-2.md#test-on-a-physical-iphone) · [W3C Geolocation specification](https://www.w3.org/TR/geolocation/)

## Notifications and simulated stores

- **Notifications** lets administrators edit English and French templates for email and SMS. Retailers select their language, channels and event types. Channels start disabled. Events include order receipt, published scheduling, next-day reminders, out for delivery, approaching arrival, successful completion and failed or partial delivery. Tracking links use the same private order tokens as the tracking screen.
- For a sandbox test, turn on a fictional retailer's channels, set one simulated failure, create a fictional order and process the queue. The history records retries and terminal outcomes. Simulated email and SMS do not leave the application. Switching off a channel suppresses pending sends. Dedupe keys distinguish a scheduled day and channel from a genuinely new event.
- **Integrations** contains API keys, signed outbound webhooks and store settings. Select Shopify or WooCommerce, enter an example.test store domain, map product SKUs or shipping methods, then **Simulate signed order**. Submit the same fictional order ID again to see the duplicate result. For a signed request from a separate test client, use the sandbox URL and one-time signing secret. [API and signed-store examples](RETAILER-API.md)

## Test offline on a phone

1. Sign in as an assigned driver while online and open the route once. The browser needs to finish loading the public application shell and the assigned route before disconnecting.
2. Start an active route online, disconnect, then reload in the same browser tab. Verify that the remaining stops and instructions are available. Queue a scan, an exception, then an outcome containing a fictional photo and signature. The interface shows pending work; success becomes final after the server validates it.
3. Reconnect in the open tab. Verify one movement per scan, one proof attempt and one exception. Try an action made stale by dispatch while disconnected. Rejected actions show their error and can be dismissed. After sign-out, verify the route and proof queue are unavailable.
4. Offline data is scoped to the driver tab. IndexedDB stores encrypted records with a 12-hour limit and a per-tab key in session storage. Completing a route and receiving the updated route list removes its cached stop data. Synced proof is removed and rejected proof is discarded locally. The same tab must reconnect before expiry. Closing the tab, browser storage eviction, device restarts and background synchronization are outside the supported pilot workflow.

## External services and production limits

| Capability | Local preview | Production dependency |
| --- | --- | --- |
| Routing and ETA | Geographic approximation, with specific warnings for missing input | Optional approved OSRM server via `ROUTING_OSRM_URL` and verified coordinates. No geocoder or routing server is configured locally. [OSRM HTTP API](https://project-osrm.org/docs/v26.6.1/http.html) |
| GPS | Foreground permission and sharing on active routes | Trusted HTTPS on phones. Continuous background operation needs a native design and consent review. |
| Email and SMS | Opt-in simulation, templates, retries and attempt history | An approved private HTTPS relay via `NOTIFICATION_RELAY_URL` and `NOTIFICATION_RELAY_TOKEN`. The relay receives only the rendered message and destination, and must implement the supplied idempotency key. Provider receipts, opt-outs and real deliverability require acceptance testing. |
| Shopify and WooCommerce | Store-specific mapping, sandbox HMAC verification, duplicate suppression and activity logs | Approved store credentials, platform registration and webhook provisioning. The demo endpoint is sandbox-only. OAuth, historical backfill, write-back and production onboarding remain future work. |
| Offline operations | Time-limited same-tab access and synchronization after reconnection | Physical iPhone testing, storage-policy validation and secure device management. |

The single-server architecture is designed for the pilot. The dispatcher can load up to 100 routes, and the planner uses indexed candidate selection and a batch route read. The concurrency benchmark uses five simultaneously active routes with 60 deliveries and 210 packages. A separate check confirms the dispatcher can load those five routes alongside 45 more drafts. Writes, background jobs, and request polling share one database connection, which is the main concurrency bottleneck. Candidate retrieval and the road distance matrix also become more expensive with more stops. Fifty simultaneously active routes, database pooling and worker separation still require production load testing.
