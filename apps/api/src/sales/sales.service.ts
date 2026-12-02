import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { Principal } from '../auth/auth.types';
import { UUID } from '../common/body';
import { DbService } from '../db/db.service';

export const INTERACTION_KINDS = ['CALL', 'VISIT', 'MEETING', 'EMAIL', 'WHATSAPP', 'NOTE'] as const;
export const PRODUCTS = ['ACCOUNT', 'SAVINGS', 'LOAN', 'CARD', 'MOBILE', 'INSURANCE', 'OTHER'] as const;
export const STAGES = ['LEAD', 'QUALIFIED', 'PROPOSAL', 'WON', 'LOST'] as const;
export type Stage = (typeof STAGES)[number];

export interface NewInteraction {
  kind: (typeof INTERACTION_KINDS)[number];
  summary: string;
  occurredAt: string | null;
  nextAction: string | null;
  nextActionOn: string | null;
}

export interface NewOpportunity {
  customerId: string;
  product: (typeof PRODUCTS)[number];
  title: string;
  amount: number | null;
  expectedCloseOn: string | null;
}

export interface OpportunityUpdate {
  stage: Stage | null;
  amount: number | null;
  expectedCloseOn: string | null;
  lostReason: string | null;
}

const CUSTOMER_NAME = `CASE WHEN c.kind = 'COMPANY' THEN c.company_name ELSE concat_ws(' ', c.first_name, c.last_name) END`;
const OPP_COLUMNS = `o.id, o.customer_id, ${CUSTOMER_NAME} AS customer_name, o.product, o.title, o.amount::text AS amount,
  o.currency, o.stage, o.expected_close_on::text AS expected_close_on, o.owner, o.lost_reason, o.created_at, o.updated_at, o.closed_at`;

/** Portefeuille commercial : contacts avec les clients, actions à faire, opportunités. */
@Injectable()
export class SalesService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  // ---------- Interactions ----------

  async addInteraction(p: Principal, customerId: string, input: NewInteraction) {
    if ((input.nextAction === null) !== (input.nextActionOn === null)) {
      throw new BadRequestException('Indiquez la prochaine action et sa date, ou ni l’une ni l’autre.');
    }
    return this.db.withInstitution(p.institutionId, async (c) => {
      await this.requireCustomer(c, customerId);
      return (
        await c.query(
          `INSERT INTO interactions (institution_id, customer_id, kind, summary, occurred_at, next_action, next_action_on, created_by)
           VALUES ($1, $2, $3, $4, coalesce($5::timestamptz, now()), $6, $7, $8)
           RETURNING id, kind, summary, occurred_at, next_action, next_action_on::text AS next_action_on, next_action_done_at, created_by`,
          [p.institutionId, customerId, input.kind, input.summary, input.occurredAt, input.nextAction, input.nextActionOn, p.username],
        )
      ).rows[0];
    });
  }

  async interactions(p: Principal, customerId: string) {
    return this.db.withInstitution(p.institutionId, async (c) => {
      await this.requireCustomer(c, customerId);
      return (
        await c.query(
          `SELECT id, kind, summary, occurred_at, next_action, next_action_on::text AS next_action_on, next_action_done_at, created_by
           FROM interactions WHERE customer_id = $1 ORDER BY occurred_at DESC LIMIT 200`,
          [customerId],
        )
      ).rows;
    });
  }

  async completeAction(p: Principal, interactionId: string) {
    if (!UUID.test(interactionId)) throw new NotFoundException('Action introuvable.');
    return this.db.withInstitution(p.institutionId, async (c) => {
      const row = (
        await c.query(
          `UPDATE interactions SET next_action_done_at = now()
           WHERE id = $1 AND next_action IS NOT NULL AND next_action_done_at IS NULL RETURNING id, next_action_done_at`,
          [interactionId],
        )
      ).rows[0];
      if (!row) throw new NotFoundException('Action introuvable ou déjà faite.');
      return row;
    });
  }

  /**
   * Agenda du chargé : actions non faites qu'il a prévues ou qui portent sur ses clients,
   * les plus anciennes d'abord (les retards remontent en tête).
   */
  async agenda(p: Principal) {
    return this.db.withInstitution(p.institutionId, async (c) =>
      (await c.query(
        `SELECT i.id, i.customer_id, ${CUSTOMER_NAME} AS customer_name, i.next_action, i.next_action_on::text AS next_action_on,
                (i.next_action_on < current_date) AS overdue
         FROM interactions i JOIN customers c ON c.id = i.customer_id
         WHERE i.next_action IS NOT NULL AND i.next_action_done_at IS NULL AND (i.created_by = $1 OR c.assigned_to = $1)
         ORDER BY i.next_action_on, i.created_at LIMIT 200`,
        [p.username],
      )).rows,
    );
  }

  // ---------- Opportunités ----------

  async createOpportunity(p: Principal, input: NewOpportunity) {
    return this.db.withInstitution(p.institutionId, async (c) => {
      await this.requireCustomer(c, input.customerId, BadRequestException);
      const id = (
        await c.query(
          `INSERT INTO opportunities (institution_id, customer_id, product, title, amount, expected_close_on, owner, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING id`,
          [p.institutionId, input.customerId, input.product, input.title, input.amount, input.expectedCloseOn, p.username],
        )
      ).rows[0].id;
      return this.loadOpportunity(c, id);
    });
  }

  async listOpportunities(p: Principal, opts: { mine: boolean; customerId?: string; open: boolean }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.mine) {
      params.push(p.username);
      where.push(`o.owner = $${params.length}`);
    }
    if (opts.customerId) {
      if (!UUID.test(opts.customerId)) return [];
      params.push(opts.customerId);
      where.push(`o.customer_id = $${params.length}`);
    }
    if (opts.open) where.push(`(o.stage NOT IN ('WON', 'LOST') OR o.closed_at > now() - interval '30 days')`);
    return this.db.withInstitution(p.institutionId, async (c) =>
      (await c.query(
        `SELECT ${OPP_COLUMNS} FROM opportunities o JOIN customers c ON c.id = o.customer_id
         ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
         ORDER BY o.expected_close_on NULLS LAST, o.created_at DESC LIMIT 500`,
        params,
      )).rows,
    );
  }

  /** Changement d'étape, de montant ou d'échéance. Une opportunité gagnée ou perdue est figée. */
  async updateOpportunity(p: Principal, id: string, u: OpportunityUpdate) {
    if (!UUID.test(id)) throw new NotFoundException('Opportunité introuvable.');
    if (u.stage === 'LOST' && !u.lostReason) throw new BadRequestException('Indiquez pourquoi l’opportunité est perdue (lostReason).');
    return this.db.withInstitution(p.institutionId, async (c) => {
      const current = (await c.query('SELECT stage FROM opportunities WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!current) throw new NotFoundException('Opportunité introuvable.');
      if (current.stage === 'WON' || current.stage === 'LOST') throw new ConflictException('Cette opportunité est close : elle ne peut plus changer.');
      await c.query(
        `UPDATE opportunities SET
           stage = coalesce($2, stage),
           amount = coalesce($3, amount),
           expected_close_on = coalesce($4::date, expected_close_on),
           lost_reason = CASE WHEN $2 = 'LOST' THEN $5 ELSE lost_reason END,
           closed_at = CASE WHEN $2 IN ('WON', 'LOST') THEN now() ELSE closed_at END,
           updated_at = now()
         WHERE id = $1`,
        [id, u.stage, u.amount, u.expectedCloseOn, u.lostReason],
      );
      if (u.stage && u.stage !== current.stage) {
        await this.audit.record(c, {
          institutionId: p.institutionId, actor: p.username, action: 'STAGE', entity: 'opportunity', entityId: id,
          details: { from: current.stage, to: u.stage },
        });
      }
      return this.loadOpportunity(c, id);
    });
  }

  /** Synthèse du pipeline par étape : nombre et montant (FCFA uniquement). */
  async pipelineSummary(p: Principal, mine: boolean) {
    return this.db.withInstitution(p.institutionId, async (c) =>
      (await c.query(
        `SELECT stage, count(*)::int AS count, coalesce(sum(amount) FILTER (WHERE currency = 'XOF'), 0)::text AS amount
         FROM opportunities
         WHERE ($1::text IS NULL OR owner = $1) AND (stage NOT IN ('WON', 'LOST') OR closed_at > now() - interval '30 days')
         GROUP BY stage`,
        [mine ? p.username : null],
      )).rows,
    );
  }

  private async loadOpportunity(c: PoolClient, id: string) {
    return (await c.query(`SELECT ${OPP_COLUMNS} FROM opportunities o JOIN customers c ON c.id = o.customer_id WHERE o.id = $1`, [id])).rows[0];
  }

  private async requireCustomer(c: PoolClient, id: string, Err: new (m: string) => Error = NotFoundException) {
    if (!UUID.test(id) || !(await c.query('SELECT 1 FROM customers WHERE id = $1', [id])).rowCount) throw new Err('Client introuvable.');
  }
}
