import type { Customer } from './api';

const whole = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const cents = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const dateTime = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Montant avec sa devise ; le franc CFA (XOF) s'affiche « FCFA ». */
export function money(value: string | number | null, currency = 'XOF'): string {
  if (value === null || value === '') return '—';
  const n = typeof value === 'number' ? value : Number(value);
  // Montant rond : sans décimales ; sinon toujours deux (1 250 000,50 et non 1 250 000,5).
  const text = Number.isInteger(n) ? whole.format(n) : cents.format(n);
  return `${text} ${currency === 'XOF' ? 'FCFA' : currency}`;
}

/** Date AAAA-MM-JJ (sans fuseau) ou horodatage ISO. */
export function day(value: string | null): string {
  if (!value) return '—';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value);
  return date.format(d);
}

export const moment = (value: string) => dateTime.format(new Date(value));

export function customerName(c: Pick<Customer, 'kind' | 'first_name' | 'last_name' | 'company_name'>): string {
  if (c.kind === 'COMPANY') return c.company_name ?? 'Sans raison sociale';
  return [c.first_name, c.last_name].filter(Boolean).join(' ');
}

/** +22376123456 → +223 76 12 34 56 */
export function phone(value: string | null): string {
  if (!value) return '—';
  const m = /^\+223(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(value);
  return m ? `+223 ${m.slice(1).join(' ')}` : value;
}

export const KYC = {
  VALID: { label: 'KYC à jour', tone: 'good' },
  PENDING: { label: 'KYC à compléter', tone: 'wait' },
  EXPIRED: { label: 'KYC expiré', tone: 'bad' },
} as const;

export const RISK = { LOW: 'Faible', MEDIUM: 'Moyen', HIGH: 'Élevé' } as const;

export const ACCOUNT_STATUS = {
  OPEN: { label: 'Ouvert', tone: 'good' },
  BLOCKED: { label: 'Bloqué', tone: 'bad' },
  CLOSED: { label: 'Clôturé', tone: 'muted' },
} as const;

export const IMPORT_STATUS = {
  QUEUED: { label: 'En attente', tone: 'wait' },
  RUNNING: { label: 'En cours', tone: 'wait' },
  DONE: { label: 'Terminé', tone: 'good' },
  DONE_WITH_ERRORS: { label: 'Terminé avec erreurs', tone: 'wait' },
  FAILED: { label: 'Échec', tone: 'bad' },
} as const;

export const DATASET = { customers: 'Clients', accounts: 'Comptes', arrears: 'Impayés' } as const;

export const KYC_REASON = {
  EXPIRED: 'Dossier expiré',
  OVERDUE: 'Revue en retard',
  PENDING: 'Dossier à compléter',
  NEVER_REVIEWED: 'PPE ou risque élevé jamais revu',
  DUE_SOON: 'Revue dans moins de 30 jours',
} as const;

export const CHANNEL = { AGENCY: 'Agence', PHONE: 'Téléphone', EMAIL: 'E-mail', WHATSAPP: 'WhatsApp', MAIL: 'Courrier', OTHER: 'Autre' } as const;

export const CATEGORY = {
  FEES: 'Frais et commissions',
  TRANSACTION: 'Opération',
  CREDIT: 'Crédit',
  CARD: 'Carte',
  MOBILE: 'Banque mobile',
  SERVICE: 'Accueil et service',
  OTHER: 'Autre',
} as const;

export const COMPLAINT_STATUS = {
  NEW: { label: 'Reçue', tone: 'wait' },
  ACKNOWLEDGED: { label: 'Accusé envoyé', tone: 'wait' },
  RESOLVED: { label: 'Résolue', tone: 'good' },
  REJECTED: { label: 'Non fondée', tone: 'muted' },
} as const;

export const EVENT = {
  CREATED: 'Réclamation enregistrée',
  ACKNOWLEDGED: 'Accusé de réception envoyé',
  NOTE: 'Note',
  ASSIGNED: 'Confiée à',
  RESOLVED: 'Résolue',
  REJECTED: 'Jugée non fondée',
} as const;

/** « dans 3 jours », « aujourd’hui », « il y a 2 jours » */
export function relativeDays(iso: string): string {
  const days = Math.round((+new Date(iso) - Date.now()) / 864e5);
  if (days === 0) return 'aujourd’hui';
  return days > 0 ? `dans ${days} jour${days > 1 ? 's' : ''}` : `il y a ${-days} jour${days < -1 ? 's' : ''}`;
}

export const INTERACTION = { CALL: 'Appel', VISIT: 'Visite', MEETING: 'Rendez-vous en agence', EMAIL: 'E-mail', WHATSAPP: 'WhatsApp', NOTE: 'Note' } as const;

export const PRODUCT = {
  ACCOUNT: 'Compte',
  SAVINGS: 'Épargne',
  LOAN: 'Crédit',
  CARD: 'Carte',
  MOBILE: 'Banque mobile',
  INSURANCE: 'Assurance',
  OTHER: 'Autre',
} as const;

export const STAGE = {
  LEAD: 'Piste',
  QUALIFIED: 'Besoin confirmé',
  PROPOSAL: 'Offre remise',
  WON: 'Signée',
  LOST: 'Perdue',
} as const;

export const OPEN_STAGES = ['LEAD', 'QUALIFIED', 'PROPOSAL'] as const;

export const LOAN_PRODUCT = {
  CONSUMER: 'Crédit à la consommation',
  SALARY_ADVANCE: 'Avance sur salaire',
  SME: 'Crédit PME',
  CAMPAIGN: 'Crédit de campagne',
  MORTGAGE: 'Crédit immobilier',
  OTHER: 'Autre crédit',
} as const;

export const LOAN_STATUS = {
  DRAFT: { label: 'En préparation', tone: 'wait' },
  SUBMITTED: { label: 'Transmise', tone: 'wait' },
  IN_REVIEW: { label: 'En analyse', tone: 'wait' },
  APPROVED: { label: 'Accordée', tone: 'good' },
  REJECTED: { label: 'Refusée', tone: 'bad' },
  WITHDRAWN: { label: 'Abandonnée', tone: 'muted' },
  SENT_TO_SIB: { label: 'Envoyée au SIB', tone: 'good' },
} as const;

export const LOAN_EVENT = {
  CREATED: 'Demande créée',
  BIC_CONSENT: 'Consentement BIC recueilli',
  DOCUMENT: 'Pièce reçue',
  SUBMITTED: 'Transmise à l’analyse',
  IN_REVIEW: 'Analyse commencée',
  APPROVED: 'Crédit accordé',
  REJECTED: 'Crédit refusé',
  WITHDRAWN: 'Demande abandonnée',
  SENT_TO_SIB: 'Envoyée au SIB pour mise en place',
} as const;

export const percent = (ratio: number) => `${(ratio * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`;

export const BUCKET = { '1-30': '1 à 30 jours', '31-60': '31 à 60 jours', '61-90': '61 à 90 jours', '90+': 'Plus de 90 jours' } as const;

export const ARREAR_STATUS = {
  OPEN: { label: 'À relancer', tone: 'wait' },
  PROMISE: { label: 'Promesse de paiement', tone: 'wait' },
  ESCALATED: { label: 'Transmis au contentieux', tone: 'bad' },
  SETTLED: { label: 'Régularisé', tone: 'good' },
} as const;

export const COLLECTION_ACTION = {
  CALL: 'Appel', SMS: 'SMS', VISIT: 'Visite', LETTER: 'Courrier de relance', PROMISE: 'Promesse de paiement',
  ESCALATED: 'Transmis au contentieux', NOTE: 'Note',
} as const;

export const CAMPAIGN_CHANNEL = { SMS: 'SMS', WHATSAPP: 'WhatsApp', EMAIL: 'E-mail' } as const;

/** État d'une campagne, de la rédaction à la fin de l'envoi. */
export function campaignState(c: { status: 'DRAFT' | 'READY'; send_status: 'SENDING' | 'DONE' | 'CANCELLED' | null }) {
  if (c.status === 'DRAFT') return { label: 'Brouillon', tone: 'muted' };
  if (c.send_status === 'SENDING') return { label: 'Envoi en cours', tone: 'wait' };
  if (c.send_status === 'DONE') return { label: 'Envoyée', tone: 'good' };
  if (c.send_status === 'CANCELLED') return { label: 'Envoi arrêté', tone: 'bad' };
  return { label: 'Prête à envoyer', tone: 'wait' };
}

export const POLICY_PRODUCT = {
  AUTO: 'Automobile', HEALTH: 'Santé', HOME: 'Habitation', LIFE_SAVINGS: 'Épargne et retraite',
  LOAN_INSURANCE: 'Assurance emprunteur', TRAVEL: 'Voyage', OTHER: 'Autre',
} as const;

export const FREQUENCY = { SINGLE: 'prime unique', ANNUAL: 'par an', SEMIANNUAL: 'par semestre', QUARTERLY: 'par trimestre', MONTHLY: 'par mois' } as const;

export const PREMIUM_STATUS = {
  UP_TO_DATE: { label: 'Primes à jour', tone: 'good' },
  DUE: { label: 'Prime à encaisser', tone: 'wait' },
  UNPAID: { label: 'Prime impayée', tone: 'bad' },
} as const;

export const INTERMEDIARY_KIND = { GENERAL_AGENT: 'Agent général', BROKER: 'Courtier', BANK: 'Guichet bancaire', DIRECT: 'Vente directe' } as const;

export const CLAIM_STATUS = {
  DECLARED: { label: 'Déclaré', tone: 'wait' },
  UNDER_REVIEW: { label: 'En instruction', tone: 'wait' },
  ACCEPTED: { label: 'Accepté, à régler', tone: 'wait' },
  REJECTED: { label: 'Refusé', tone: 'muted' },
  SETTLED: { label: 'Réglé', tone: 'good' },
} as const;

export const CLAIM_EVENT = {
  DECLARED: 'Sinistre déclaré', UNDER_REVIEW: 'Instruction commencée', ACCEPTED: 'Prise en charge acceptée',
  REJECTED: 'Prise en charge refusée', SETTLED: 'Indemnité réglée', NOTE: 'Note',
} as const;
