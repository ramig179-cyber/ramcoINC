import type { InvoiceLine } from './commercial.ts'

export const commercialLabels: Record<string, [string, string]> = {
  service: ['Delivery service', 'Service de livraison'], doorstep: ['Doorstep', 'Au seuil'], room: ['Room of choice', 'Pièce au choix'],
  white_glove: ['White glove', 'Service haut de gamme'], extra_pieces: ['Additional pieces', 'Colis supplémentaires'],
  discount: ['Volume discount', 'Rabais de volume'], rate_adjustment: ['Rate adjustment', 'Ajustement tarifaire'],
  stairs: ['Stairs', 'Escaliers'], waiting: ['Waiting time', 'Temps d’attente'], additional_item: ['Additional item', 'Article supplémentaire'],
  failed_delivery: ['Failed delivery', 'Livraison échouée'], return: ['Return', 'Retour'], exchange: ['Exchange', 'Échange'],
  oversized: ['Oversized item', 'Article hors format'], distance: ['Distance', 'Distance'], storage: ['Storage', 'Entreposage'],
  warehouse_handling: ['Warehouse handling', 'Manutention en entrepôt'], other: ['Other', 'Autre'],
  driver_wages: ['Driver wages', 'Salaires des chauffeurs'], helper_wages: ['Helper wages', 'Salaires des aides'],
  payroll: ['Payroll expenses', 'Frais de paie'], fuel: ['Fuel', 'Carburant'], truck_payment: ['Truck payments', 'Paiements de camion'],
  insurance: ['Insurance', 'Assurance'], maintenance: ['Maintenance and repairs', 'Entretien et réparations'],
  truck_rental: ['Truck rentals', 'Location de camions'], warehouse_rent: ['Warehouse rent', 'Loyer de l’entrepôt'],
  software: ['Software', 'Logiciels'], claims: ['Claims and damages', 'Réclamations et dommages'],
  transfer: ['Bank transfer', 'Virement bancaire'], cheque: ['Cheque', 'Chèque'], cash: ['Cash', 'Espèces'],
  payment: ['Payment', 'Paiement'], refund: ['Refund', 'Remboursement'], invoice: ['Invoice', 'Facture'], credit: ['Credit note', 'Note de crédit'],
  daily: ['Daily', 'Quotidien'], weekly: ['Weekly', 'Hebdomadaire'], biweekly: ['Biweekly', 'Aux deux semaines'],
  monthly: ['Monthly', 'Mensuel'], custom: ['Custom', 'Personnalisé'], general: ['General business', 'Frais généraux'],
  truck: ['Truck', 'Camion'], route: ['Route', 'Tournée'], draft: ['Draft', 'Brouillon'], approved: ['Approved', 'Approuvée'],
  issued: ['Issued', 'Émise'], canceled: ['Canceled', 'Annulée'],
}

export function invoiceLineTitle(line: InvoiceLine, language: 'en' | 'fr') {
  if (line.kind === 'manual') return language === 'en' ? line.title_en : line.title_fr
  const key = line.kind === 'service' && line.service ? line.service : line.kind
  return commercialLabels[key]?.[language === 'en' ? 0 : 1] ?? key
}
