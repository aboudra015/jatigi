import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { Principal } from '../auth/auth.types';
import { UUID } from '../common/body';
import { DbService } from '../db/db.service';

export const INTERMEDIARY_KINDS = ['GENERAL_AGENT', 'BROKER', 'BANK', 'DIRECT'] as const;
export const PRODUCTS = ['AUTO', 'HEALTH', 'HOME', 'LIFE_SAVINGS', 'LOAN_INSURANCE', 'TRAVEL', 'OTHER'] as const;
export const FREQUENCIES = ['SINGLE', 'ANNUAL', 'SEMIANNUAL', 'QUARTERLY', 'MONTHLY'] as const;
export const PREMIUM_STATUSES = ['UP_TO_DATE', 'DUE', 'UNPAID'] as const;
export const POLICY_FILTERS = ['active', 'renewals', 'premiums', 'all'] as const;
export const CLAIM_FILTERS = ['open', 'closed', 'all'] as const;

/** Prime ramenée à l'année : sert aux volumes et commissions par intermédiaire. */
export const ANNUAL_FACTOR: Record<(typeof FREQUENCIES)[number], number> = { SINGLE: 1, ANNUAL: 1, SEMIANNUAL: 2, QUARTERLY: 4, MONTHLY: 12 };
export const ANNUAL_SQL = `p.premium_amount * CASE p.premium_frequency WHEN 'SEMIANNUAL' THEN 2 WHEN 'QUARTERLY' THEN 4 WHEN 'MONTHLY' THEN 12 ELSE 1 END`;

export interface NewPolicy {
  customerId: string;
  product: (typeof PRODUCTS)[number];
  policyNumber: string | null;
  intermediaryId: string | null;
  startDate: string;
  endDate: string;
  premiumAmount: number;
  premiumFrequency: (typeof FREQUENCIES)[number];
  insuredAmount: number | null;
  loanApplicationId?: string | null;
}

const NAME = `CASE WHEN c.kind = 'COMPANY' THEN c.company_name ELSE concat_ws(' ', c.first_name, c.last_name) END`;
const POLICY_SELECT = `
  SELECT p.id, p.policy_number, p.customer_id, ${NAME} AS customer_name, c.external_ref AS customer_ref, p.product,
         p.intermediary_id, i.name AS intermediary_name, i.kind AS intermediary_kind, p.loan_application_id,
         p.start_date::text AS start_date, p.end_date::text AS end_date, p.premium_amount::text AS premium_amount,
         p.premium_frequency, p.premium_status, p.insured_amount::text AS insured_amount, p.currency, p.status,
         (p.end_date - current_date) AS days_to_end, p.created_by, p.created_at
  FROM policies p JOIN customers c ON c.id = p.customer_id LEFT JOIN intermediaries i ON i.id = p.intermediary_id`;
const CLAIM_SELECT = `
  SELECT k.id, k.reference, k.policy_id, p.policy_number, p.product, k.customer_id, ${NAME} AS customer_name,
         k.occurred_on::text AS occurred_on, k.declared_at, k.description, k.estimated_amount::text AS estimated_amount,
         k.status, k.decided_by, k.decided_at, k.settled_amount::text AS settled_amount, k.settled_at, k.created_by,
         (current_date - k.declared_at::date) AS age_days
  FROM claims k JOIN policies p ON p.id = k.policy_id JOIN customers c ON c.id = k.customer_id`;

/** Assurance : intermédiaires, polices et échéances, sinistres, bancassurance. */
@Injectable()
export class InsuranceService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  // ---------- Intermédiaires ----------

  async createIntermediary(p: Principal, input: { code: string; name: string; kind: (typeof INTERMEDIARY_KINDS)[number]; phone: string | null; email: string | null; commissionRatePct: number | null }) {
    return this.db.withInstitution(p.institutionId, async (c) => {
      try {
        return (
          await c.query(
            `INSERT INTO intermediaries (institution_id, code, name, kind, phone, email, commission_rate_pct)
             VALUES ($1, upper($2), $3, $4, $5, $6, coalesce($7, 0)) RETURNING id, code, name, kind, phone, email, commission_rate_pct::text, active`,
            [p.institutionId, input.code, input.name, input.kind, input.phone, input.email, input.commissionRatePct],
          )
        ).rows[0];
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw new ConflictException(`Le code ${input.code.toUpperCase()} est déjà utilisé.`);
        throw e;
      }
    });
  }

  /** Intermédiaires avec leur portefeuille actif : nombre de polices, primes annuelles et commission estimée. */
  async intermediaries(p: Principal) {
    return this.db.withInstitution(p.institutionId, async (c) =>
      (await c.query(
        `SELECT i.id, i.code, i.name, i.kind, i.phone, i.email, i.commission_rate_pct::text AS commission_rate_pct, i.active,
                count(p.id)::int AS policies,
                coalesce(sum(${ANNUAL_SQL}), 0)::text AS annual_premiums,
                round(coalesce(sum(${ANNUAL_SQL}), 0) * i.commission_rate_pct / 100, 2)::text AS estimated_commission
         FROM intermediaries i LEFT JOIN policies p ON p.intermediary_id = i.id AND p.status = 'ACTIVE'
         GROUP BY i.id ORDER BY i.name`,
      )).rows,
    );
  }

  // ---------- Polices ----------

  async createPolicy(p: Principal, input: NewPolicy) {
    if (!UUID.test(input.customerId)) throw new BadRequestException('Client inconnu.');
    if (input.intermediaryId && !UUID.test(input.intermediaryId)) throw new BadRequestException('Intermédiaire inconnu.');
    if (input.endDate <= input.startDate) throw new BadRequestException('La date d’échéance doit suivre la date d’effet.');
    return this.db.withInstitution(p.institutionId, async (c) => {
      if (!(await c.query('SELECT 1 FROM customers WHERE id = $1', [input.customerId])).rowCount) throw new BadRequestException('Client inconnu.');
      if (input.intermediaryId && !(await c.query('SELECT 1 FROM intermediaries WHERE id = $1 AND active', [input.intermediaryId])).rowCount) {
        throw new BadRequestException('Intermédiaire inconnu ou inactif.');
      }
      try {
        const id = (
          await c.query(
            `INSERT INTO policies (institution_id, policy_number, customer_id, product, intermediary_id, loan_application_id,
               start_date, end_date, premium_amount, premium_frequency, insured_amount, created_by)
             VALUES ($1, coalesce($2, 'POL-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('policy_number_seq')::text, 6, '0')),
               $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
            [p.institutionId, input.policyNumber, input.customerId, input.product, input.intermediaryId, input.loanApplicationId ?? null,
              input.startDate, input.endDate, input.premiumAmount, input.premiumFrequency, input.insuredAmount, p.username],
          )
        ).rows[0].id;
        await this.audit.record(c, { institutionId: p.institutionId, actor: p.username, action: 'CREATE', entity: 'policy', entityId: id });
        return this.loadPolicy(c, id);
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw new ConflictException('Ce numéro de police ou cette assurance emprunteur existe déjà.');
        throw e;
      }
    });
  }

  async policies(p: Principal, filter: (typeof POLICY_FILTERS)[number], customerId?: string) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter === 'active') where.push(`p.status = 'ACTIVE'`);
    // Renouvellements : polices actives arrivant à échéance dans les 60 jours (ou déjà échues).
    if (filter === 'renewals') where.push(`p.status = 'ACTIVE' AND p.end_date <= current_date + 60`);
    if (filter === 'premiums') where.push(`p.status = 'ACTIVE' AND p.premium_status <> 'UP_TO_DATE'`);
    if (customerId) {
      if (!UUID.test(customerId)) return [];
      params.push(customerId);
      where.push(`p.customer_id = $${params.length}`);
    }
    const order = filter === 'renewals' ? 'p.end_date' : 'p.created_at DESC';
    return this.db.withInstitution(p.institutionId, async (c) =>
      (await c.query(`${POLICY_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT 500`, params)).rows,
    );
  }

  getPolicy(p: Principal, id: string) {
    return this.db.withInstitution(p.institutionId, (c) => this.loadPolicy(c, id));
  }

  /** Renouvellement : nouvelle échéance, prime remise à jour. */
  async renew(p: Principal, id: string, endDate: string) {
    return this.policyChange(p, id, async (c, pol) => {
      if (endDate <= pol.end_date) throw new BadRequestException('La nouvelle échéance doit être postérieure à l’échéance actuelle.');
      await c.query(`UPDATE policies SET end_date = $2, premium_status = 'UP_TO_DATE', updated_at = now() WHERE id = $1`, [id, endDate]);
      await this.audit.record(c, { institutionId: p.institutionId, actor: p.username, action: 'RENEW', entity: 'policy', entityId: id, details: { from: pol.end_date, to: endDate } });
    });
  }

  async setPremiumStatus(p: Principal, id: string, status: (typeof PREMIUM_STATUSES)[number]) {
    return this.policyChange(p, id, async (c) => {
      await c.query('UPDATE policies SET premium_status = $2, updated_at = now() WHERE id = $1', [id, status]);
    });
  }

  async cancel(p: Principal, id: string, reason: string) {
    return this.policyChange(p, id, async (c) => {
      await c.query(`UPDATE policies SET status = 'CANCELLED', updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record(c, { institutionId: p.institutionId, actor: p.username, action: 'CANCEL', entity: 'policy', entityId: id, details: { reason } });
    });
  }

  // ---------- Bancassurance ----------

  /** Assurance emprunteur adossée à un crédit accordé : capital assuré = montant prêté, durée = durée du prêt. */
  async insureLoan(p: Principal, loanId: string, input: { intermediaryId: string | null; premiumAmount: number; premiumFrequency: (typeof FREQUENCIES)[number] }) {
    if (!UUID.test(loanId)) throw new NotFoundException('Demande de crédit introuvable.');
    const loan = await this.db.withInstitution(p.institutionId, async (c) =>
      (await c.query(
        `SELECT customer_id, amount::text AS amount, duration_months, status, coalesce(decided_at, now())::date::text AS start
         FROM loan_applications WHERE id = $1`,
        [loanId],
      )).rows[0],
    );
    if (!loan) throw new NotFoundException('Demande de crédit introuvable.');
    if (!['APPROVED', 'SENT_TO_SIB'].includes(loan.status)) throw new ConflictException('Seul un crédit accordé peut être assuré.');
    const end = new Date(`${loan.start}T12:00:00Z`);
    end.setUTCMonth(end.getUTCMonth() + loan.duration_months);
    return this.createPolicy(p, {
      customerId: loan.customer_id, product: 'LOAN_INSURANCE', policyNumber: null, intermediaryId: input.intermediaryId,
      startDate: loan.start, endDate: end.toISOString().slice(0, 10), premiumAmount: input.premiumAmount,
      premiumFrequency: input.premiumFrequency, insuredAmount: Number(loan.amount), loanApplicationId: loanId,
    });
  }

  /** Crédits accordés sans assurance emprunteur : la première opportunité de bancassurance. */
  async bancassuranceOpportunities(p: Principal) {
    return this.db.withInstitution(p.institutionId, async (c) =>
      (await c.query(
        `SELECT l.id, l.reference, l.customer_id, ${NAME} AS customer_name, l.product, l.amount::text AS amount, l.currency,
                l.duration_months, l.decided_at
         FROM loan_applications l JOIN customers c ON c.id = l.customer_id
         WHERE l.status IN ('APPROVED', 'SENT_TO_SIB')
           AND NOT EXISTS (SELECT 1 FROM policies p WHERE p.loan_application_id = l.id AND p.status = 'ACTIVE')
         ORDER BY l.decided_at DESC LIMIT 200`,
      )).rows,
    );
  }

  // ---------- Sinistres ----------

  async declareClaim(p: Principal, input: { policyId: string; occurredOn: string; description: string; estimatedAmount: number | null }) {
    if (!UUID.test(input.policyId)) throw new BadRequestException('Police inconnue.');
    if (input.occurredOn > new Date().toISOString().slice(0, 10)) throw new BadRequestException('La date du sinistre ne peut pas être dans le futur.');
    return this.db.withInstitution(p.institutionId, async (c) => {
      const pol = (
        await c.query('SELECT customer_id, status, start_date::text AS start_date, end_date::text AS end_date FROM policies WHERE id = $1', [input.policyId])
      ).rows[0];
      if (!pol) throw new BadRequestException('Police inconnue.');
      if (pol.status !== 'ACTIVE') throw new ConflictException('La police n’est pas en vigueur.');
      if (input.occurredOn < pol.start_date || input.occurredOn > pol.end_date) {
        throw new ConflictException(`Sinistre hors de la période de garantie (du ${pol.start_date} au ${pol.end_date}).`);
      }
      const id = (
        await c.query(
          `INSERT INTO claims (institution_id, reference, policy_id, customer_id, occurred_on, description, estimated_amount, created_by)
           VALUES ($1, 'SIN-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('claim_number_seq')::text, 6, '0'), $2, $3, $4, $5, $6, $7)
           RETURNING id`,
          [p.institutionId, input.policyId, pol.customer_id, input.occurredOn, input.description, input.estimatedAmount, p.username],
        )
      ).rows[0].id;
      await this.claimEvent(c, p, id, 'DECLARED', null);
      return this.loadClaim(c, id);
    });
  }

  async claims(p: Principal, filter: (typeof CLAIM_FILTERS)[number], customerId?: string) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter === 'open') where.push(`k.status IN ('DECLARED', 'UNDER_REVIEW', 'ACCEPTED')`);
    if (filter === 'closed') where.push(`k.status IN ('REJECTED', 'SETTLED')`);
    if (customerId) {
      if (!UUID.test(customerId)) return [];
      params.push(customerId);
      where.push(`k.customer_id = $${params.length}`);
    }
    return this.db.withInstitution(p.institutionId, async (c) =>
      (await c.query(`${CLAIM_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY k.declared_at LIMIT 500`, params)).rows,
    );
  }

  getClaim(p: Principal, id: string) {
    return this.db.withInstitution(p.institutionId, (c) => this.loadClaim(c, id));
  }

  startClaimReview(p: Principal, id: string) {
    return this.claimChange(p, id, ['DECLARED'], async (c) => {
      await c.query(`UPDATE claims SET status = 'UNDER_REVIEW' WHERE id = $1`, [id]);
      await this.claimEvent(c, p, id, 'UNDER_REVIEW', null);
    });
  }

  decideClaim(p: Principal, id: string, decision: 'ACCEPTED' | 'REJECTED', note: string) {
    return this.claimChange(p, id, ['UNDER_REVIEW'], async (c) => {
      await c.query('UPDATE claims SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1', [id, decision, p.username]);
      await this.claimEvent(c, p, id, decision, note);
      await this.audit.record(c, { institutionId: p.institutionId, actor: p.username, action: decision, entity: 'claim', entityId: id });
    });
  }

  settleClaim(p: Principal, id: string, amount: number, note: string | null) {
    return this.claimChange(p, id, ['ACCEPTED'], async (c) => {
      await c.query(`UPDATE claims SET status = 'SETTLED', settled_amount = $2, settled_at = now() WHERE id = $1`, [id, amount]);
      await this.claimEvent(c, p, id, 'SETTLED', note);
      await this.audit.record(c, { institutionId: p.institutionId, actor: p.username, action: 'SETTLE', entity: 'claim', entityId: id, details: { amount } });
    });
  }

  claimNote(p: Principal, id: string, text: string) {
    return this.claimChange(p, id, ['DECLARED', 'UNDER_REVIEW', 'ACCEPTED', 'REJECTED', 'SETTLED'], (c) => this.claimEvent(c, p, id, 'NOTE', text));
  }

  // ---------- Interne ----------

  private async policyChange(p: Principal, id: string, fn: (c: PoolClient, pol: { end_date: string }) => Promise<unknown>) {
    if (!UUID.test(id)) throw new NotFoundException('Police introuvable.');
    return this.db.withInstitution(p.institutionId, async (c) => {
      const pol = (await c.query(`SELECT status, end_date::text AS end_date FROM policies WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!pol) throw new NotFoundException('Police introuvable.');
      if (pol.status !== 'ACTIVE') throw new ConflictException('Cette police n’est plus en vigueur.');
      await fn(c, pol);
      return this.loadPolicy(c, id);
    });
  }

  private async claimChange(p: Principal, id: string, allowed: string[], fn: (c: PoolClient) => Promise<unknown>) {
    if (!UUID.test(id)) throw new NotFoundException('Sinistre introuvable.');
    return this.db.withInstitution(p.institutionId, async (c) => {
      const k = (await c.query('SELECT status FROM claims WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!k) throw new NotFoundException('Sinistre introuvable.');
      if (!allowed.includes(k.status)) throw new ConflictException('Action impossible à ce stade du dossier.');
      await fn(c);
      return this.loadClaim(c, id);
    });
  }

  private async loadPolicy(c: PoolClient, id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Police introuvable.');
    const policy = (await c.query(`${POLICY_SELECT} WHERE p.id = $1`, [id])).rows[0];
    if (!policy) throw new NotFoundException('Police introuvable.');
    const claims = (await c.query(`${CLAIM_SELECT} WHERE k.policy_id = $1 ORDER BY k.declared_at DESC`, [id])).rows;
    return { ...policy, claims };
  }

  private async loadClaim(c: PoolClient, id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Sinistre introuvable.');
    const claim = (await c.query(`${CLAIM_SELECT} WHERE k.id = $1`, [id])).rows[0];
    if (!claim) throw new NotFoundException('Sinistre introuvable.');
    const events = (await c.query('SELECT kind, text, actor, at FROM claim_events WHERE claim_id = $1 ORDER BY at, id', [id])).rows;
    return { ...claim, events };
  }

  private async claimEvent(c: PoolClient, p: Principal, id: string, kind: string, text: string | null) {
    await c.query('INSERT INTO claim_events (institution_id, claim_id, kind, text, actor) VALUES ($1, $2, $3, $4, $5)', [p.institutionId, id, kind, text, p.username]);
  }
}
