import { clearSession, loadSession } from './session';

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Appel à l'API avec l'identité de la session. Une session refusée renvoie vers la connexion. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const s = loadSession();
  const headers = new Headers(init.headers);
  if (s?.kind === 'keycloak' && s.accessToken) headers.set('Authorization', `Bearer ${s.accessToken}`);
  if (s?.kind === 'dev') {
    headers.set('x-dev-user', s.username);
    headers.set('x-dev-institution', s.institution);
    headers.set('x-dev-roles', s.roles.join(','));
    if (s.devToken) headers.set('x-dev-token', s.devToken);
  }
  const res = await fetch(`/api/v1${path}`, { ...init, headers });
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (res.status === 401) {
    clearSession();
    window.location.assign('/connexion?expiree=1');
  }
  if (!res.ok) {
    const msg = body?.message;
    throw new ApiError(Array.isArray(msg) ? msg.join(' ') : msg ?? `Erreur ${res.status}`, res.status);
  }
  return body as T;
}

export interface Customer {
  id: string;
  external_ref: string;
  kind: 'PERSON' | 'COMPANY';
  first_name: string | null;
  last_name: string | null;
  company_name: string | null;
  birth_date: string | null;
  phone: string | null;
  email: string | null;
  branch_code: string | null;
  segment: string | null;
  kyc_status: 'PENDING' | 'VALID' | 'EXPIRED';
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH' | null;
  pep: boolean;
  kyc_reviewed_at: string | null;
  kyc_next_review_on: string | null;
  assigned_to: string | null;
  marketing_opt_in: boolean;
  marketing_opt_in_at: string | null;
  source_updated_at: string | null;
}

export interface Interaction {
  id: string;
  kind: 'CALL' | 'VISIT' | 'MEETING' | 'EMAIL' | 'WHATSAPP' | 'NOTE';
  summary: string;
  occurred_at: string;
  next_action: string | null;
  next_action_on: string | null;
  next_action_done_at: string | null;
  created_by: string;
}

export interface AgendaItem {
  id: string;
  customer_id: string;
  customer_name: string;
  next_action: string;
  next_action_on: string;
  overdue: boolean;
}

export type Stage = 'LEAD' | 'QUALIFIED' | 'PROPOSAL' | 'WON' | 'LOST';

export interface Opportunity {
  id: string;
  customer_id: string;
  customer_name: string;
  product: 'ACCOUNT' | 'SAVINGS' | 'LOAN' | 'CARD' | 'MOBILE' | 'INSURANCE' | 'OTHER';
  title: string;
  amount: string | null;
  currency: string;
  stage: Stage;
  expected_close_on: string | null;
  owner: string;
  lost_reason: string | null;
  closed_at: string | null;
}

export interface KycReview {
  id: string;
  decision: 'VALID' | 'PENDING' | 'EXPIRED';
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH';
  pep: boolean;
  notes: string;
  next_review_on: string;
  reviewed_by: string;
  created_at: string;
}

export interface WorklistItem extends Pick<Customer, 'id' | 'external_ref' | 'kind' | 'first_name' | 'last_name' | 'company_name' | 'kyc_status' | 'risk_level' | 'pep' | 'kyc_next_review_on' | 'kyc_reviewed_at'> {
  reason: 'EXPIRED' | 'OVERDUE' | 'PENDING' | 'NEVER_REVIEWED' | 'DUE_SOON';
}

export type ComplaintStatus = 'NEW' | 'ACKNOWLEDGED' | 'RESOLVED' | 'REJECTED';

export interface Complaint {
  id: string;
  reference: string;
  customer_id: string;
  customer_name: string;
  customer_ref: string;
  channel: string;
  category: string;
  subject: string;
  description: string;
  status: ComplaintStatus;
  assigned_to: string | null;
  received_at: string;
  ack_due_at: string;
  response_due_at: string;
  acknowledged_at: string | null;
  closed_at: string | null;
  resolution: string | null;
  created_by: string;
  ack_overdue: boolean;
  response_overdue: boolean;
  events?: { kind: string; text: string | null; actor: string; at: string }[];
}

export interface Account {
  id: string;
  external_ref: string;
  product_code: string;
  currency: string;
  balance: string | null;
  status: 'OPEN' | 'BLOCKED' | 'CLOSED';
  opened_at: string | null;
}

export interface Page<T> {
  total: number;
  page: number;
  pageSize: number;
  items: T[];
}

export interface ImportRun {
  id: string;
  connector: string;
  dataset: 'customers' | 'accounts' | 'arrears';
  file_name: string;
  status: 'QUEUED' | 'RUNNING' | 'DONE' | 'DONE_WITH_ERRORS' | 'FAILED';
  rows_total: number;
  rows_ok: number;
  rows_error: number;
  errors?: { line: number; message: string }[];
  requested_by: string;
  created_at: string;
  finished_at: string | null;
}

export interface Connector {
  id: string;
  label: string;
  datasets: string[];
}

export type LoanStatus = 'DRAFT' | 'SUBMITTED' | 'IN_REVIEW' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'SENT_TO_SIB';

export interface LoanApplication {
  id: string;
  reference: string;
  customer_id: string;
  customer_name: string;
  customer_ref: string;
  product: 'CONSUMER' | 'SALARY_ADVANCE' | 'SME' | 'CAMPAIGN' | 'MORTGAGE' | 'OTHER';
  amount: string;
  currency: string;
  duration_months: number;
  annual_rate_pct: string | null;
  purpose: string;
  monthly_income: string | null;
  existing_monthly_debt: string;
  status: LoanStatus;
  bic_consent_at: string | null;
  bic_consent_by: string | null;
  submitted_at: string | null;
  decided_at: string | null;
  decided_by: string | null;
  decision_note: string | null;
  sent_to_sib_at: string | null;
  created_by: string;
  created_at: string;
  documents?: { kind: string; label: string; required: boolean; received_at: string | null; received_by: string | null }[];
  events?: { kind: string; text: string | null; actor: string; at: string }[];
  analysis?: { installment: number; ratio: number } | null;
}

export interface Arrear {
  id: string;
  account_id: string;
  customer_id: string;
  customer_name: string;
  customer_ref: string;
  phone: string | null;
  assigned_to: string | null;
  account_ref: string;
  product_code: string;
  amount_due: string;
  currency: string;
  days_past_due: number;
  bucket: '1-30' | '31-60' | '61-90' | '90+';
  status: 'OPEN' | 'PROMISE' | 'ESCALATED' | 'SETTLED';
  promise_amount: string | null;
  promise_date: string | null;
  promise_broken: boolean;
  first_seen_at: string;
  settled_at: string | null;
  last_action_at: string | null;
  actions?: { kind: string; text: string | null; promise_amount: string | null; promise_date: string | null; actor: string; at: string }[];
}

export interface Campaign {
  id: string;
  name: string;
  channel: 'SMS' | 'WHATSAPP' | 'EMAIL';
  message?: string;
  filters?: { segments?: string[]; branches?: string[]; kind?: string; productCodes?: string[] };
  status: 'DRAFT' | 'READY';
  recipients_count: number | null;
  created_by: string;
  created_at: string;
  launched_at: string | null;
  send_status: 'SENDING' | 'DONE' | 'CANCELLED' | null;
  provider: string | null;
  sent?: number;
  delivered?: number;
  failed?: number;
  send_started_at?: string | null;
  send_started_by?: string | null;
  send_finished_at?: string | null;
  counts?: Partial<Record<RecipientStatus, number>>;
  failures?: { address: string; error: string | null; customer_name: string; customer_id: string }[];
}

export type RecipientStatus = 'PENDING' | 'QUEUED' | 'SENDING' | 'SENT' | 'DELIVERED' | 'FAILED' | 'SKIPPED';

export interface MessagingInfo {
  provider: string;
  label: string;
  simulated: boolean;
  channels: ('SMS' | 'WHATSAPP')[];
  inbound: boolean;
  ratePerSecond: number;
  quietHours: [number, number] | null;
  timeZone: string;
  quietNow: boolean;
  webhooks: { status: string; inbound: string | null } | null;
}

export interface Intermediary {
  id: string;
  code: string;
  name: string;
  kind: 'GENERAL_AGENT' | 'BROKER' | 'BANK' | 'DIRECT';
  phone: string | null;
  email: string | null;
  commission_rate_pct: string;
  active: boolean;
  policies: number;
  annual_premiums: string;
  estimated_commission: string;
}

export interface Claim {
  id: string;
  reference: string;
  policy_id: string;
  policy_number: string;
  product: Policy['product'];
  customer_id: string;
  customer_name: string;
  occurred_on: string;
  declared_at: string;
  description: string;
  estimated_amount: string | null;
  status: 'DECLARED' | 'UNDER_REVIEW' | 'ACCEPTED' | 'REJECTED' | 'SETTLED';
  decided_by: string | null;
  settled_amount: string | null;
  settled_at: string | null;
  created_by: string;
  age_days: number;
  events?: { kind: string; text: string | null; actor: string; at: string }[];
}

export interface Policy {
  id: string;
  policy_number: string;
  customer_id: string;
  customer_name: string;
  product: 'AUTO' | 'HEALTH' | 'HOME' | 'LIFE_SAVINGS' | 'LOAN_INSURANCE' | 'TRAVEL' | 'OTHER';
  intermediary_id: string | null;
  intermediary_name: string | null;
  loan_application_id: string | null;
  start_date: string;
  end_date: string;
  premium_amount: string;
  premium_frequency: 'SINGLE' | 'ANNUAL' | 'SEMIANNUAL' | 'QUARTERLY' | 'MONTHLY';
  premium_status: 'UP_TO_DATE' | 'DUE' | 'UNPAID';
  insured_amount: string | null;
  currency: string;
  status: 'ACTIVE' | 'SUSPENDED' | 'CANCELLED';
  days_to_end: number;
  claims?: Claim[];
}

export interface BancassuranceOpportunity {
  id: string;
  reference: string;
  customer_id: string;
  customer_name: string;
  product: LoanApplication['product'];
  amount: string;
  currency: string;
  duration_months: number;
}
