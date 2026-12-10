# Retailer API v1

Use the local preview or a business-approved private HTTPS environment. Sign in as a retailer and open **Integrations → Create sandbox key**. Choose scopes and copy the credential when it appears. A credential uses the retailer's organization and the active account that created it. Revoking the key or deactivating its owner ends access.

| Endpoint | Scope | Result |
| --- | --- | --- |
| `POST /api/v1/orders` | `orders:write` | Creates an order and distinct package identifiers. Send an `Idempotency-Key` header. |
| `GET /api/v1/orders/{id}` | `orders:read` | Returns the order reference, current status and package statuses. |
| `GET /api/v1/orders/{id}/labels.pdf?lang=en` | `labels:read` | Returns PDF labels. Use `lang=fr` for French. |
| `POST /api/v1/orders/{id}/tracking` | `tracking:read` | Returns the current tracking token and expiry. The customer can open `/track#TOKEN`. |

API keys use the `Authorization: Bearer` header. They do not grant browser-session access. Writes take JSON. A retailer repeating the same idempotency key and normalized body gets the same order, even if it uses another key for the same organization. Reusing the idempotency key with changed fields returns HTTP 409. Unauthorized credentials return 401, and missing scopes return 403. An inaccessible order returns 404. Per-key and per-IP request limits return 429.

## Example with PowerShell

```powershell
$deliveryApiUrl = 'http://127.0.0.1:4173'
$deliveryApiHeaders = @{
  Authorization = 'Bearer REPLACE_WITH_SANDBOX_KEY'
  'Idempotency-Key' = 'fictional-order-2026-001'
}
$deliveryApiOrder = @{
  external_reference = 'FICTIONAL-001'
  recipient = 'Alex Démo'
  phone = '514-555-0102'
  email = 'recipient@example.test'
  street = '99 rue Exemple'
  unit = ''
  city = 'Montréal'
  postal_code = 'H2T 2S8'
  pickup = 'Salle de démonstration'
  delivery_date = $null
  window = '09:00–13:00'
  service = 'doorstep'
  description = 'Table de démonstration'
  billable_pieces = 3
  instructions = ''
  handling = ''
  fulfillment_path = 'direct'
} | ConvertTo-Json
$deliveryApiCreated = Invoke-RestMethod -Uri "$deliveryApiUrl/api/v1/orders" -Method Post -Headers $deliveryApiHeaders -ContentType 'application/json' -Body $deliveryApiOrder
$deliveryApiOrderId = $deliveryApiCreated.id
Invoke-RestMethod -Uri "$deliveryApiUrl/api/v1/orders/$deliveryApiOrderId" -Headers $deliveryApiHeaders
```

## Signed event delivery

Subscribe to `order.status_changed` and `delivery.completed` in the **Integrations** workspace. The signing secret appears at creation. Each request has `X-Delivery-Id`, `X-Delivery-Event`, `X-Delivery-Timestamp` (Unix seconds) and `X-Delivery-Signature`. The last header is `sha256=<hex HMAC>`, computed over the UTF-8 bytes of the timestamp, a period, and the raw JSON body.

```ts
import { createHmac, timingSafeEqual } from 'node:crypto'

export function verifyDelivery(secret: string, timestamp: string, body: Buffer, signature: string) {
  if (!/^\d{10}$/.test(timestamp) || !/^sha256=[a-f0-9]{64}$/.test(signature)) return false
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return false
  const expected = createHmac('sha256', secret).update(timestamp + '.').update(body).digest('hex')
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature.slice(7), 'hex'))
}
```

Keep the raw request bytes for verification. Deduplicate accepted events by `X-Delivery-Id`, which stays stable across attempts. Return a 2xx status after durable receipt. Delivery OS logs each attempt, retries unsuccessful events with backoff, and ends automatic attempts after the fifth send. A pending retry can be moved forward from the delivery log.

To exercise retries locally, create a sandbox subscription with one simulated failure, send a test event, and open its delivery log. The first attempt records HTTP 503. Use **Retry now** or wait for scheduled retry. The next attempt records HTTP 204. Outbound HTTPS receivers require an exact origin in `WEBHOOK_ALLOWED_ORIGINS`.
# Signed store sandbox

In **Integrations → Shopify and WooCommerce**, create a simulated store with an `example.test` domain and copy its signing secret. Choose a service for each shipping code or product SKU. A single mapped shipping method takes precedence over the product mappings. Conflicting matches and out-of-area destinations are recorded in the activity log. Imports use existing order pricing, package IDs, tenant controls and delivery address validation.

Send raw UTF-8 JSON to the connector’s sandbox URL shown in the UI. Compute Base64 HMAC-SHA256 over the exact bytes sent. Use the following headers with a fictional receipt ID and store domain.

| Platform | URL | Headers |
| --- | --- | --- |
| Shopify | `POST /api/sandbox/stores/shopify/:id` | `X-Shopify-Hmac-SHA256`, `X-Shopify-Shop-Domain`, `X-Shopify-Webhook-Id`, `X-Shopify-Topic: orders/create` |
| WooCommerce | `POST /api/sandbox/stores/woocommerce/:id` | `X-WC-Webhook-Signature`, `X-WC-Webhook-Source` (store URL), `X-WC-Webhook-Delivery-Id`, `X-WC-Webhook-Topic: order.created` |

For Shopify, send `id`, `shipping_address`, `line_items` and optional `shipping_lines`, `email` and `note`. For WooCommerce, use `shipping`, `line_items` and optional `billing`, `shipping_lines` and `customer_note`. Use a Canadian address with Quebec province, a deliverable postal code format, a fictional contact and at most 30 pieces. Successful, duplicate and rejected orders have separate activity results. An invalid signature, a revoked connection, a store mismatch or an unsupported topic receives HTTP 403.

The sandbox accepts simulated stores only. Key management and outbound status webhooks remain available in the existing integration workspace. Shopify and WooCommerce document their sender-side signature formats. [Shopify webhook verification](https://shopify.dev/docs/apps/build/webhooks/verify-deliveries) · [WooCommerce webhook API](https://developer.woocommerce.com/docs/apis/rest-api/v3/webhooks/)
