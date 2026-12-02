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

export const DATASET = { customers: 'Clients', accounts: 'Comptes' } as const;
