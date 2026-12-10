import { createContext, useContext } from 'react'
import type { ReactNode } from 'react'
import { AlertCircle, Check, LoaderCircle } from 'lucide-react'
import type { Language } from '../shared/domain.ts'
import type { BusinessProfile,Catalog } from '../shared/launch.ts'
import { RequestError } from './client.ts'

export const LanguageContext = createContext<Language>('en')
export const BusinessContext = createContext<{ profile?:BusinessProfile; services?:Catalog }>({})
export function useLanguage() {
  const lang = useContext(LanguageContext)
  const business = useContext(BusinessContext)
  return { lang,business, t: (en: string, fr: string) => lang === 'fr' ? fr : en,
    label: (key: string) => business.services?.[key as keyof Catalog]?.name[lang] ?? labels[key]?.[lang === 'fr' ? 1 : 0] ?? key }
}

const labels: Record<string, [string, string]> = {
  admin: ['Administrator', 'Administration'], retailer: ['Retailer', 'Détaillant'], driver: ['Driver', 'Chauffeur'],
  warehouse: ['Warehouse', 'Entrepôt'], doorstep: ['Doorstep', 'Au seuil'], room: ['Room of choice', 'Pièce au choix'],
  finance: ['Finance', 'Finances'],
  white_glove: ['White glove', 'Service haut de gamme'], accepted: ['Accepted', 'Acceptée'], scheduled: ['Scheduled', 'Planifiée'],
  out_for_delivery: ['Out for delivery', 'En livraison'], delivered: ['Delivered', 'Livrée'], draft: ['Draft', 'Brouillon'],
  published: ['Published', 'Publiée'], in_progress: ['In progress', 'En cours'], completed: ['Completed', 'Terminée'],
  expected: ['Expected', 'Attendue'], picked_up: ['Picked up', 'Ramassée'], loaded: ['Loaded', 'Chargée'], voided: ['Voided', 'Annulée'],
  pickup: ['Pick up', 'Ramasser'], load: ['Load', 'Charger'], deliver: ['Deliver', 'Livrer'], submit: ['Order submitted', 'Commande soumise'],
  submitted: ['Order submitted', 'Commande soumise'], edited: ['Order edited', 'Commande modifiée'],
  unassigned: ['Removed from route', 'Retirée de la tournée'], reordered: ['Stop reordered', 'Arrêt déplacé'],
  route_published: ['Route published', 'Tournée publiée'], scan_pickup: ['Pickup scanned', 'Ramassage numérisé'],
  scan_load: ['Load scanned', 'Chargement numérisé'], scan_deliver: ['Delivery scanned', 'Livraison numérisée'],
  direct: ['Direct delivery', 'Livraison directe'], partial: ['Partially delivered', 'Livraison partielle'], failed: ['Failed delivery', 'Échec de livraison'],
  received: ['Received', 'Reçu'], stored: ['In storage', 'En stockage'], returned: ['Returned', 'Retourné'],
  damaged: ['Damaged', 'Endommagé'], missing: ['Missing', 'Manquant'], delayed: ['Delayed', 'En retard'],
  warehouse_receive: ['Receive', 'Réceptionner'], warehouse_putaway: ['Put away', 'Mettre en stockage'],
  warehouse_transfer: ['Transfer', 'Transférer'], warehouse_load: ['Load truck', 'Charger le camion'],
  warehouse_receive_return: ['Receive return', 'Réceptionner un retour'], warehouse_damage: ['Report damaged', 'Signaler un dommage'],
  warehouse_missing: ['Report missing', 'Signaler un colis manquant'],
  customer_unavailable: ['Customer unavailable', 'Client indisponible'], address_issue: ['Address issue', 'Problème d’adresse'],
  access_issue: ['Access issue', 'Problème d’accès'], refused: ['Refused by customer', 'Refus du client'], other: ['Other', 'Autre'],
  waiting: ['Waiting time', 'Temps d’attente'], stairs: ['Stairs', 'Escaliers'], additional_item: ['Additional item', 'Article supplémentaire'],
  failed_delivery: ['Failed delivery', 'Livraison échouée'], oversized: ['Oversized item', 'Article hors format'],
  distance: ['Distance', 'Distance'], storage: ['Storage', 'Entreposage'], warehouse_handling: ['Warehouse handling', 'Manutention en entrepôt'],
  pending: ['Pending', 'En attente'], approved: ['Approved', 'Approuvé'], rejected: ['Rejected', 'Refusé'],
  requested: ['Requested', 'Demandé'], return: ['Return', 'Retour'], exchange: ['Exchange', 'Échange'],
  attempt_recorded: ['Delivery attempt recorded', 'Tentative de livraison enregistrée'],
  exception_reported: ['Exception reported', 'Exception signalée'], exception_resolved: ['Exception resolved', 'Exception résolue'],
  charge_proposed: ['Charge proposed', 'Frais proposés'], charge_approved: ['Charge approved', 'Frais approuvés'],
  charge_rejected: ['Charge rejected', 'Frais refusés'],
  return_requested: ['Return or exchange requested', 'Retour ou échange demandé'],
  return_approved: ['Return or exchange approved', 'Retour ou échange approuvé'],
  return_rejected: ['Return or exchange rejected', 'Retour ou échange refusé'],
  return_received: ['Return received', 'Retour reçu'], exchange_replacement: ['Exchange replacement created', 'Remplacement créé'],
  status_corrected: ['Status corrected', 'Statut corrigé'], tracking_issued: ['Tracking link issued', 'Lien de suivi créé'],
  tracking_revoked: ['Tracking link revoked', 'Lien de suivi révoqué'], imported: ['Imported from a file', 'Importée depuis un fichier'],
  route_load_override: ['Departure authorized with missing packages', 'Départ autorisé avec des colis manquants'],
  route_created: ['Route created', 'Tournée créée'], retailer_rate_changed: ['Retailer rate updated', 'Tarif détaillant modifié'],
  retailer_created: ['Retailer added', 'Détaillant ajouté'], truck_created: ['Truck added', 'Camion ajouté'],
  warehouse_location_created: ['Storage location added', 'Emplacement ajouté'], invited: ['Invitation issued', 'Invitation envoyée'],
  account_access_changed: ['Account access changed', 'Accès au compte modifié'], demo_seed_complete: ['Demo records created', 'Dossiers de démonstration créés'],
}

const messages: Record<string, [string, string]> = {
  mfa_invalid: ['The verification code or challenge is invalid. Start sign-in again if it expired.',
    'Le code ou la demande de vérification est invalide. Recommencez la connexion si elle a expiré.'],
  invalid_reset: ['This reset link is invalid or has expired.', 'Ce lien de réinitialisation est invalide ou a expiré.'],
  invalid_logo: ['Choose a PNG or JPEG logo under 145 KB.', 'Choisissez un logo PNG ou JPEG de moins de 145 Ko.'],
  intake_closed: ['New online requests are closed.', 'Les nouvelles demandes en ligne sont fermées.'],
  service_disabled: ['Choose a service currently available for new deliveries.', 'Choisissez un service actuellement disponible pour les nouvelles livraisons.'],
  role_in_use: ['Finish or reassign this employee’s active routes before changing their role.',
    'Terminez ou réaffectez les tournées actives de cette personne avant de modifier son rôle.'],
  invalid_login: ['Check your email and password.', 'Vérifiez votre courriel et votre mot de passe.'],
  sign_in_required: ['Your session has expired. Sign in again.', 'Votre session a expiré. Reconnectez-vous.'],
  invalid_fields: ['Check the highlighted fields and try again.', 'Vérifiez les champs indiqués et réessayez.'],
  connection: ['Connection lost. Reconnect and retry.', 'Connexion perdue. Reconnectez-vous et réessayez.'],
  forbidden: ['Your account cannot access this action.', 'Votre compte ne peut pas effectuer cette action.'],
  not_found: ['This record is unavailable.', 'Ce dossier est indisponible.'],
  select_retailer: ['Select a retailer.', 'Sélectionnez un détaillant.'],
  edit_conflict: ['This order changed. Reopen it before editing.', 'La commande a changé. Rouvrez-la avant de la modifier.'],
  order_locked: ['Dispatch has locked this order for editing.', 'La répartition a verrouillé la modification de cette commande.'],
  route_conflict: ['This truck or driver has a route on that date.', 'Ce camion ou ce chauffeur a déjà une tournée à cette date.'],
  route_locked: ['This route cannot be changed in its current state.', 'Cette tournée ne peut pas être modifiée dans son état actuel.'],
  route_empty: ['Add a delivery before publishing the route.', 'Ajoutez une livraison avant de publier la tournée.'],
  already_assigned: ['This order is already assigned.', 'Cette commande est déjà affectée.'],
  invalid_assignment: ['Select an available truck and active driver.', 'Choisissez un camion disponible et un chauffeur actif.'],
  missing_pieces: ['Load every expected package before starting the route.', 'Chargez tous les colis attendus avant de commencer la tournée.'],
  wrong_piece: ['This package is not on the selected route.', 'Ce colis ne fait pas partie de la tournée sélectionnée.'],
  invalid_scan: ['This scan is unavailable at the current package or route stage.', 'Ce scan est indisponible à cette étape du colis ou de la tournée.'],
  operation_conflict: ['Start a new scan and try again.', 'Lancez une nouvelle lecture et réessayez.'],
  invalid_invite: ['This invitation has expired or has already been used.', 'Cette invitation a expiré ou a déjà été utilisée.'],
  email_exists: ['An account already uses this email.', 'Un compte utilise déjà ce courriel.'],
  self_revoke: ['You cannot deactivate your own account.', 'Vous ne pouvez pas désactiver votre propre compte.'],
  rate_limited: ['Too many attempts. Try again in a few minutes.', 'Trop de tentatives. Réessayez dans quelques minutes.'],
  duplicate: ['A record with these details already exists.', 'Un dossier avec ces renseignements existe déjà.'],
  server_error: ['Something went wrong. Try again.', 'Une erreur est survenue. Réessayez.'],
  custody_locked: ['This action conflicts with the package’s current custody or delivery path.', 'L’opération est incompatible avec la garde ou le parcours actuel du colis.'],
  custody_reason: ['Confirm the package is awaiting departure and enter a reason.', 'Vérifiez que le colis est en attente de départ et saisissez un motif.'],
  choose_route: ['Select a published route.', 'Sélectionnez une tournée publiée.'],
  choose_location: ['Select an active warehouse location.', 'Sélectionnez un emplacement actif.'],
  receive_first: ['Receive this package at the warehouse before loading it.', 'Réceptionnez ce colis à l’entrepôt avant de le charger.'],
  invalid_proof: ['Choose a supported photo or redraw the signature.', 'Choisissez une photo compatible ou tracez à nouveau la signature.'],
  attempt_locked: ['This delivery attempt cannot be recorded at the current route or stop stage.', 'Cette tentative ne peut pas être enregistrée à cette étape.'],
  attempt_pieces: ['The outcome must match the number of packages verified at this stop.', 'Le résultat doit correspondre au nombre de colis vérifiés à cet arrêt.'],
  already_reviewed: ['This item was already reviewed. Refresh to see the decision.', 'Cet élément a déjà été examiné. Actualisez pour voir la décision.'],
  status_unchanged: ['Select a different status.', 'Sélectionnez un autre statut.'],
  correction_conflict: ['The correction conflicts with the route or package history.', 'La correction est incompatible avec l’historique de la tournée ou des colis.'],
  return_unavailable: ['Select delivered packages without an active return or exchange.', 'Sélectionnez des colis livrés sans retour ni échange en cours.'],
  return_approval_required: ['This package needs an approved return or exchange before receiving.', 'Ce colis nécessite un retour ou un échange approuvé avant la réception.'],
  tracking_unavailable: ['This tracking link is invalid or has expired.', 'Ce lien de suivi est invalide ou a expiré.'],
  queue_unavailable: ['Offline storage is unavailable. Reconnect before submitting this action.', 'Le stockage hors ligne est indisponible. Reconnectez-vous avant de soumettre cette action.'],
  queue_full: ['The offline queue is full. Reconnect to synchronize it before adding actions.', 'La file hors ligne est pleine. Reconnectez-vous pour la synchroniser avant d’ajouter des actions.'],
  location_unavailable: ['Location is unavailable. Check browser permissions and open Delivery OS over HTTPS.', 'La position est indisponible. Vérifiez les autorisations et ouvrez Delivery OS via HTTPS.'],
  planning_conflict: ['Resolve the capacity or scheduling warnings before approving the plan.', 'Corrigez les alertes de capacité ou d’horaire avant d’approuver le plan.'],
  planning_changed: ['The route or its estimates changed. Review and approve a fresh preview.', 'La tournée ou ses estimations ont changé. Vérifiez et approuvez un nouvel aperçu.'],
  planning_limit: ['Plan up to 60 deliveries on one route.', 'Planifiez au maximum 60 livraisons sur une tournée.'],
  planning_piece_total: ['The package measurements must account for every piece.', 'Les mesures doivent couvrir tous les colis.'],
  schedule_changed: ['The schedule changed. Reload tracking to review the current appointment.', 'L’horaire a changé. Rechargez le suivi pour consulter le rendez-vous actuel.'],
  store_mapping_required: ['Map an eligible product or shipping method to a single delivery service.', 'Associez un produit ou un mode d’expédition admissible à un seul service de livraison.'],
  store_signature_invalid: ['This signed request could not be verified.', 'La signature de cette requête n’a pas pu être vérifiée.'],
  tracking_template_required: ['Include {{tracking_url}} in the notification body.', 'Incluez {{tracking_url}} dans le corps de la notification.'],
  zone_overlap: ['A postal prefix already belongs to another zone.', 'Un préfixe postal appartient déjà à une autre zone.'],
  import_headers: ['Use the Excel template and include all required columns once.', 'Utilisez le modèle Excel et incluez chaque colonne requise une seule fois.'],
  import_empty: ['Add at least one order row.', 'Ajoutez au moins une ligne de commande.'],
  import_expired: ['Generate a fresh import preview before confirming.', 'Générez un nouvel aperçu avant la confirmation.'],
  import_file: ['Choose a readable .xlsx or .csv file.', 'Choisissez un fichier .xlsx ou .csv lisible.'],
  import_size: ['Use a file under 2 MB with up to 250 orders.', 'Utilisez un fichier de moins de 2 Mo contenant jusqu’à 250 commandes.'],
  copy_failed: ['Select and copy the link from the field.', 'Sélectionnez et copiez le lien depuis le champ.'],
  invoice_sources_unavailable: ['A selected delivery or charge was already reserved or is no longer eligible.', 'Une livraison ou un frais sélectionné est déjà réservé ou n’est plus admissible.'],
  invoice_no_items: ['Select eligible deliveries or add a manual line.', 'Sélectionnez des livraisons admissibles ou ajoutez une ligne manuelle.'],
  invoice_total_invalid: ['The invoice total exceeds the supported range.', 'Le total de la facture dépasse la plage prise en charge.'],
  invoice_state: ['The invoice is in a different stage. Refresh and check its status.', 'La facture est à une autre étape. Actualisez et vérifiez son statut.'],
  credit_above_invoice: ['The credit exceeds the remaining invoice subtotal.', 'Le crédit dépasse le sous-total restant de la facture.'],
  payment_invalid: ['Check the posting date and the available balance or refund amount.', 'Vérifiez la date et le solde à payer ou à rembourser.'],
  expense_receipt_invalid: ['Choose a valid PDF, PNG or JPEG under 2 MB.', 'Choisissez un PDF, PNG ou JPEG valide de moins de 2 Mo.'],
  expense_not_active: ['This expense or recurrence is already inactive.', 'Cette dépense ou récurrence est déjà inactive.'],
  route_below_target: ['Enter an administrator reason before publishing this route below target.', 'Saisissez un motif administrateur avant de publier cette tournée sous l’objectif.'],
  integration_key_limit: ['Revoke an unused key before creating another.', 'Révoquez une clé inutilisée avant d’en créer une autre.'],
  integration_auth_required: ['Supply an active API credential.', 'Fournissez une clé API active.'],
  integration_scope: ['This API key lacks the required permission.', 'Cette clé API ne possède pas l’autorisation requise.'],
  webhook_destination: ['Choose the local sandbox or an approved HTTPS receiver.', 'Choisissez le bac à sable local ou un destinataire HTTPS approuvé.'],
  webhook_limit: ['Revoke an unused subscription before creating another.', 'Révoquez un abonnement inutilisé avant d’en créer un autre.'],
}

export function ErrorNote({ error }: { error: unknown }) {
  const { lang } = useLanguage()
  if (!error) return null
  const code = error instanceof RequestError ? error.code : 'server_error'
  return <div className="notice error" role="alert"><AlertCircle size={18} /> { (messages[code] ?? messages.server_error)[lang === 'fr' ? 1 : 0] }</div>
}

export function Success({ children }: { children: ReactNode }) {
  return <div className="notice" role="status"><Check size={18} />{children}</div>
}

export function Busy() {
  const { t } = useLanguage()
  return <div className="busy" role="status"><LoaderCircle size={20} className="spinner" />{t('Loading…', 'Chargement…')}</div>
}

export function Badge({ status }: { status: string }) {
  const { label } = useLanguage()
  return <span className={'badge status-' + status}>{['completed', 'delivered', 'loaded'].includes(status) ? <Check size={12} /> : <span className="dot" />}{label(status)}</span>
}

export function Brand() {
  const { profile }=useContext(BusinessContext)
  return <span className="brand"><img src={profile?.logo || '/icon.svg'} alt="" width="36" height="36" />
    {profile?.name ? <span>{profile.name}</span> : <span>Delivery<span className="brand-os"> OS</span></span>}</span>
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><strong>{title}</strong>{children && <p>{children}</p>}</div>
}
