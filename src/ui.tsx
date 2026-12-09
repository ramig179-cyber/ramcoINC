import { createContext, useContext } from 'react'
import type { ReactNode } from 'react'
import { AlertCircle, Check, LoaderCircle } from 'lucide-react'
import type { Language } from '../shared/domain.ts'
import { RequestError } from './client.ts'

export const LanguageContext = createContext<Language>('en')
export function useLanguage() {
  const lang = useContext(LanguageContext)
  return { lang, t: (en: string, fr: string) => lang === 'fr' ? fr : en, label: (key: string) => labels[key]?.[lang === 'fr' ? 1 : 0] ?? key }
}

const labels: Record<string, [string, string]> = {
  admin: ['Administrator', 'Administration'], retailer: ['Retailer', 'Détaillant'], driver: ['Driver', 'Chauffeur'],
  warehouse: ['Warehouse', 'Entrepôt'], doorstep: ['Doorstep', 'Au seuil'], room: ['Room of choice', 'Pièce au choix'],
  white_glove: ['White glove', 'Service haut de gamme'], accepted: ['Accepted', 'Acceptée'], scheduled: ['Scheduled', 'Planifiée'],
  out_for_delivery: ['Out for delivery', 'En livraison'], delivered: ['Delivered', 'Livrée'], draft: ['Draft', 'Brouillon'],
  published: ['Published', 'Publiée'], in_progress: ['In progress', 'En cours'], completed: ['Completed', 'Terminée'],
  expected: ['Expected', 'Attendue'], picked_up: ['Picked up', 'Ramassée'], loaded: ['Loaded', 'Chargée'], voided: ['Voided', 'Annulée'],
  pickup: ['Pick up', 'Ramasser'], load: ['Load', 'Charger'], deliver: ['Deliver', 'Livrer'], submit: ['Order submitted', 'Commande soumise'],
  submitted: ['Order submitted', 'Commande soumise'], edited: ['Order edited', 'Commande modifiée'],
  unassigned: ['Removed from route', 'Retirée de la tournée'], reordered: ['Stop reordered', 'Arrêt déplacé'],
  route_published: ['Route published', 'Tournée publiée'], scan_pickup: ['Pickup scanned', 'Ramassage numérisé'],
  scan_load: ['Load scanned', 'Chargement numérisé'], scan_deliver: ['Delivery scanned', 'Livraison numérisée'],
}

const messages: Record<string, [string, string]> = {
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
  return <span className="brand"><img src="/icon.svg" alt="" width="36" height="36" /><span>Delivery<span className="brand-os"> OS</span></span></span>
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><strong>{title}</strong>{children && <p>{children}</p>}</div>
}
