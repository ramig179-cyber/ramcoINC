import type { Service } from './domain.ts'

export const importColumns = ['external_reference', 'recipient', 'phone', 'email', 'street', 'unit', 'city',
  'postal_code', 'pickup', 'service', 'description', 'billable_pieces', 'delivery_date', 'window',
  'instructions', 'handling', 'fulfillment_path']
export const frenchImportColumns = ['Référence', 'Destinataire', 'Téléphone', 'Courriel', 'Adresse', 'Unité', 'Ville',
  'Code postal', 'Ramassage', 'Service', 'Description', 'Pièces', 'Date livraison', 'Plage horaire',
  'Instructions', 'Manutention', 'Parcours']
export type ImportCell = string | number | null
export type ImportPreview = {
  id: string; entries: { row: number; reference: string; recipient: string; city: string; issues: string[]; pieces?: number; service?: Service }[];
}
export type ImportSummary = { created: { row: number; id: string; reference: string }[]; skipped: { row: number; issue: string }[] }
