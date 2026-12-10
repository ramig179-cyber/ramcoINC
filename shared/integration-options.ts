export const integrationScopes = ['orders:write', 'orders:read', 'labels:read', 'tracking:read'] as const
export const webhookEvents = ['order.status_changed', 'delivery.completed'] as const
export type IntegrationScope = typeof integrationScopes[number]
export type KeyMetadata = {
  id: string; name: string; prefix: string; organization_id: string; scopes: IntegrationScope[];
  created_at: string; expires_at: string | null; revoked_at: string | null;
}
export type WebhookSubscription = {
  id: string; name: string; organization_id: string; url: string | null; events: typeof webhookEvents[number][];
  sandbox_failures: number; created_at: string; revoked_at: string | null;
}
export type WebhookDelivery = {
  id: string; subscription_id: string; kind: string; state: string; attempts: number; next_at: string;
  created_at: string; payload: Record<string, unknown>;
  log: { attempt: number; sent_at: string; status_code: number | null; outcome: string; signature: string | null; signature_time: string | null }[];
}
