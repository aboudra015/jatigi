import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { Principal } from '../auth/auth.types';
import { UUID } from '../common/body';
import { DbService } from '../db/db.service';
import { debtRatio, LoanProduct, REQUIRED_DOCUMENTS } from './credit-rules';

export interface NewLoanApplication {
  customerId: string;
  opportunityId: string | null;
  product: LoanProduct;
  amount: number;
  durationMonths: number;
  annualRatePct: number | null;
  purpose: string;
  monthlyIncome: number | null;
  existingMonthlyDebt: number;
}

export const LOAN_FILTERS = ['open', 'review', 'decided', 'all'] as const;

const STATUS_LABEL: Record<string, string> = {
  DRAFT: 'En préparation', SUBMITTED: 'Transmise', IN_REVIEW: 'En analyse', APPROVED: 'Accordée',
  REJECTED: 'Refusée', WITHDRAWN: 'Abandonnée', SENT_TO_SIB: 'Envoyée au SIB',
};

const SELECT = `
  SELECT l.id, l.reference, l.customer_id, l.opportunity_id, l.product, l.amount::text AS amount, l.currency,
         l.duration_months, l.annual_rate_pct::text AS annual_rate_pct, l.purpose, l.monthly_income::text AS monthly_income,
         l.existing_monthly_debt::text AS existing_monthly_debt, l.status, l.bic_consent_at, l.bic_consent_by,
         l.submitted_at, l.decided_at, l.decided_by, l.decision_note, l.sent_to_sib_at, l.created_by, l.created_at,
         c.external_ref AS customer_ref,
         CASE WHEN c.kind = 'COMPANY' THEN c.company_name ELSE concat_ws(' ', c.first_name, c.last_name) END AS customer_name
  FROM loan_applications l JOIN customers c ON c.id = l.customer_id`;

/** Parcours crédit : préparation par le chargé, analyse et décision par un analyste distinct, envoi au SIB. */
@Injectable()
export class CreditService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  async create(p: Principal, input: NewLoanApplication) {
    if (!UUID.test(input.customerId)) throw new BadRequestException('Client inconnu.');
    if (input.opportunityId && !UUID.test(input.opportunityId)) throw new BadRequestException('Opportunité inconnue.');
    return this.db.withInstitution(p.institutionId, async (c) => {
      if (!(await c.query('SELECT 1 FROM customers WHERE id = $1', [input.customerId])).rowCount) throw new BadRequestException('Client inconnu.');
      if (input.opportunityId &&
        !(await c.query('SELECT 1 FROM opportunities WHERE id = $1 AND customer_id = $2', [input.opportunityId, input.customerId])).rowCount) {
        throw new BadRequestException('Opportunité inconnue pour ce client.');
      }
      const id = (
        await c.query(
          `INSERT INTO loan_applications (institution_id, reference, customer_id, opportunity_id, product, amount, duration_months,
             annual_rate_pct, purpose, monthly_income, existing_monthly_debt, created_by)
           VALUES ($1, 'CRD-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('loan_number_seq')::text, 6, '0'),
             $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
          [p.institutionId, input.customerId, input.opportunityId, input.product, input.amount, input.durationMonths,
            input.annualRatePct, input.purpose, input.monthlyIncome, input.existingMonthlyDebt, p.username],
        )
      ).rows[0].id;
      for (const d of REQUIRED_DOCUMENTS[input.product]) {
        await c.query('INSERT INTO loan_documents (institution_id, application_id, kind, label, required) VALUES ($1, $2, $3, $4, $5)', [
          p.institutionId, id, d.kind, d.label, d.required,
        ]);
      }
      await this.event(c, p, id, 'CREATED', null);
      return this.load(c, id);
    });
  }

  async list(p: Principal, filter: (typeof LOAN_FILTERS)[number], customerId?: string) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter === 'open') where.push(`l.status IN ('DRAFT', 'SUBMITTED', 'IN_REVIEW')`);
    if (filter === 'review') where.push(`l.status IN ('SUBMITTED', 'IN_REVIEW')`);
    if (filter === 'decided') where.push(`l.status IN ('APPROVED', 'REJECTED', 'SENT_TO_SIB')`);
    if (customerId) {
      if (!UUID.test(customerId)) return [];
      params.push(customerId);
      where.push(`l.customer_id = $${params.length}`);
    }
    return this.db.withInstitution(p.institutionId, async (c) =>
      (await c.query(`${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY l.created_at DESC LIMIT 500`, params)).rows,
    );
  }

  get(p: Principal, id: string) {
    return this.db.withInstitution(p.institutionId, (c) => this.load(c, id));
  }

  /** Consentement du client à la consultation et au partage avec le Bureau d'information sur le crédit. */
  recordBicConsent(p: Principal, id: string) {
    return this.transition(p, id, ['DRAFT'], async (c) => {
      await c.query('UPDATE loan_applications SET bic_consent_at = now(), bic_consent_by = $2, updated_at = now() WHERE id = $1', [id, p.username]);
      await this.event(c, p, id, 'BIC_CONSENT', null);
    });
  }

  receiveDocument(p: Principal, id: string, kind: string) {
    return this.transition(p, id, ['DRAFT', 'SUBMITTED', 'IN_REVIEW'], async (c) => {
      const doc = (
        await c.query(
          `UPDATE loan_documents SET received_at = now(), received_by = $3
           WHERE application_id = $1 AND kind = $2 AND received_at IS NULL RETURNING label`,
          [id, kind, p.username],
        )
      ).rows[0];
      if (!doc) throw new BadRequestException('Pièce inconnue ou déjà reçue.');
      await this.event(c, p, id, 'DOCUMENT', doc.label);
    });
  }

  /** Transmission à l'analyse : consentement BIC et toutes les pièces obligatoires exigés. */
  submit(p: Principal, id: string) {
    return this.transition(p, id, ['DRAFT'], async (c, app) => {
      if (!app.bic_consent_at) throw new ConflictException('Recueillez d’abord le consentement du client pour le Bureau d’information sur le crédit.');
      const missing = (
        await c.query('SELECT label FROM loan_documents WHERE application_id = $1 AND required AND received_at IS NULL ORDER BY label', [id])
      ).rows.map((r) => r.label);
      if (missing.length) throw new ConflictException(`Pièces manquantes : ${missing.join(' ; ')}.`);
      await c.query(`UPDATE loan_applications SET status = 'SUBMITTED', submitted_at = now(), updated_at = now() WHERE id = $1`, [id]);
      await this.event(c, p, id, 'SUBMITTED', null);
    });
  }

  startReview(p: Principal, id: string) {
    return this.transition(p, id, ['SUBMITTED'], async (c) => {
      await c.query(`UPDATE loan_applications SET status = 'IN_REVIEW', updated_at = now() WHERE id = $1`, [id]);
      await this.event(c, p, id, 'IN_REVIEW', null);
    });
  }

  /** Décision par un analyste qui n'a pas monté le dossier (règle des quatre yeux). */
  decide(p: Principal, id: string, decision: 'APPROVED' | 'REJECTED', note: string) {
    return this.transition(p, id, ['IN_REVIEW'], async (c, app) => {
      if (app.created_by === p.username) throw new ForbiddenException('Vous avez monté ce dossier : un autre analyste doit le décider.');
      await c.query(
        `UPDATE loan_applications SET status = $2, decided_at = now(), decided_by = $3, decision_note = $4, updated_at = now() WHERE id = $1`,
        [id, decision, p.username, note],
      );
      await this.event(c, p, id, decision, note);
      await this.audit.record(c, { institutionId: p.institutionId, actor: p.username, action: decision, entity: 'loan_application', entityId: id });
      if (decision === 'APPROVED' && app.opportunity_id) {
        await c.query(
          `UPDATE opportunities SET stage = 'WON', closed_at = now(), updated_at = now() WHERE id = $1 AND stage NOT IN ('WON', 'LOST')`,
          [app.opportunity_id],
        );
      }
    });
  }

  withdraw(p: Principal, id: string, reason: string) {
    return this.transition(p, id, ['DRAFT', 'SUBMITTED', 'IN_REVIEW'], async (c) => {
      await c.query(`UPDATE loan_applications SET status = 'WITHDRAWN', updated_at = now() WHERE id = $1`, [id]);
      await this.event(c, p, id, 'WITHDRAWN', reason);
    });
  }

  /**
   * Fichier des crédits accordés, à charger dans le SIB pour la mise en place. Les dossiers exportés passent
   * au statut « Envoyée au SIB » dans la même transaction : un dossier n'est jamais exporté deux fois.
   */
  async exportToSib(p: Principal): Promise<{ count: number; csv: string }> {
    return this.db.withInstitution(p.institutionId, async (c) => {
      const rows = (
        await c.query(
          `${SELECT} WHERE l.status = 'APPROVED' ORDER BY l.decided_at FOR UPDATE OF l`,
        )
      ).rows;
      const header = 'REFERENCE;CLI_NUM;PRODUIT;MONTANT;DEVISE;DUREE_MOIS;TAUX_ANNUEL;DATE_DECISION;DECIDEUR';
      const lines = rows.map((r) =>
        [r.reference, r.customer_ref, r.product, r.amount, r.currency, r.duration_months, r.annual_rate_pct ?? '',
          new Date(r.decided_at).toISOString().slice(0, 10), r.decided_by].join(';'),
      );
      for (const r of rows) {
        await c.query(`UPDATE loan_applications SET status = 'SENT_TO_SIB', sent_to_sib_at = now(), updated_at = now() WHERE id = $1`, [r.id]);
        await this.event(c, p, r.id, 'SENT_TO_SIB', null);
      }
      if (rows.length) {
        await this.audit.record(c, { institutionId: p.institutionId, actor: p.username, action: 'EXPORT_SIB', entity: 'loan_application', details: { count: rows.length } });
      }
      return { count: rows.length, csv: [header, ...lines].join('\r\n') + '\r\n' };
    });
  }

  private async transition(
    p: Principal, id: string, allowed: string[],
    fn: (c: PoolClient, app: { status: string; created_by: string; bic_consent_at: string | null; opportunity_id: string | null }) => Promise<unknown>,
  ) {
    if (!UUID.test(id)) throw new NotFoundException('Demande introuvable.');
    return this.db.withInstitution(p.institutionId, async (c) => {
      const app = (await c.query('SELECT status, created_by, bic_consent_at, opportunity_id FROM loan_applications WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!app) throw new NotFoundException('Demande introuvable.');
      if (!allowed.includes(app.status)) throw new ConflictException(`Action impossible : la demande est au statut « ${STATUS_LABEL[app.status]} ».`);
      await fn(c, app);
      return this.load(c, id);
    });
  }

  private async load(c: PoolClient, id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Demande introuvable.');
    const app = (await c.query(`${SELECT} WHERE l.id = $1`, [id])).rows[0];
    if (!app) throw new NotFoundException('Demande introuvable.');
    const documents = (
      await c.query('SELECT kind, label, required, received_at, received_by FROM loan_documents WHERE application_id = $1 ORDER BY required DESC, label', [id])
    ).rows;
    const events = (await c.query('SELECT kind, text, actor, at FROM loan_events WHERE application_id = $1 ORDER BY at, id', [id])).rows;
    const analysis = debtRatio({
      amount: Number(app.amount),
      durationMonths: app.duration_months,
      annualRatePct: app.annual_rate_pct === null ? null : Number(app.annual_rate_pct),
      monthlyIncome: app.monthly_income === null ? null : Number(app.monthly_income),
      existingMonthlyDebt: Number(app.existing_monthly_debt),
    });
    return { ...app, documents, events, analysis };
  }

  private async event(c: PoolClient, p: Principal, id: string, kind: string, text: string | null) {
    await c.query('INSERT INTO loan_events (institution_id, application_id, kind, text, actor) VALUES ($1, $2, $3, $4, $5)', [
      p.institutionId, id, kind, text, p.username,
    ]);
  }
}
