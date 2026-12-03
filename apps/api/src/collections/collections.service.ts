import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { Principal } from '../auth/auth.types';
import { UUID } from '../common/body';
import { DbService } from '../db/db.service';

export const ACTION_KINDS = ['CALL', 'SMS', 'VISIT', 'LETTER', 'PROMISE', 'NOTE'] as const;
export const BUCKETS = ['1-30', '31-60', '61-90', '90+'] as const;
export const COLLECTION_FILTERS = ['open', 'broken', 'escalated', 'settled'] as const;

/** Tranche de retard, de 1-30 jours à plus de 90 jours. */
export const BUCKET_SQL = `CASE WHEN a.days_past_due <= 30 THEN '1-30' WHEN a.days_past_due <= 60 THEN '31-60'
  WHEN a.days_past_due <= 90 THEN '61-90' ELSE '90+' END`;

const SELECT = `
  SELECT a.id, a.account_id, a.customer_id, a.amount_due::text AS amount_due, a.currency, a.days_past_due, a.status,
         a.promise_amount::text AS promise_amount, a.promise_date::text AS promise_date, a.first_seen_at, a.settled_at,
         ${BUCKET_SQL} AS bucket,
         (a.status = 'PROMISE' AND a.promise_date < current_date) AS promise_broken,
         ac.external_ref AS account_ref, ac.product_code,
         c.external_ref AS customer_ref, c.phone, c.assigned_to,
         CASE WHEN c.kind = 'COMPANY' THEN c.company_name ELSE concat_ws(' ', c.first_name, c.last_name) END AS customer_name,
         (SELECT max(at) FROM collection_actions x WHERE x.arrear_id = a.id) AS last_action_at
  FROM arrears a JOIN accounts ac ON ac.id = a.account_id JOIN customers c ON c.id = a.customer_id`;

/** Recouvrement amiable : suivi des impayés remontés par le SIB, relances et promesses de paiement. */
@Injectable()
export class CollectionsService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  async list(p: Principal, filter: (typeof COLLECTION_FILTERS)[number], opts: { bucket?: string; mine?: boolean; customerId?: string }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter === 'open') where.push(`a.status IN ('OPEN', 'PROMISE')`);
    if (filter === 'broken') where.push(`a.status = 'PROMISE' AND a.promise_date < current_date`);
    if (filter === 'escalated') where.push(`a.status = 'ESCALATED'`);
    if (filter === 'settled') where.push(`a.status = 'SETTLED'`);
    if (opts.bucket) {
      if (!BUCKETS.includes(opts.bucket as (typeof BUCKETS)[number])) throw new BadRequestException(`bucket doit valoir : ${BUCKETS.join(', ')}.`);
      params.push(opts.bucket);
      where.push(`${BUCKET_SQL} = $${params.length}`);
    }
    if (opts.mine) {
      params.push(p.username);
      where.push(`c.assigned_to = $${params.length}`);
    }
    if (opts.customerId) {
      if (!UUID.test(opts.customerId)) return [];
      params.push(opts.customerId);
      where.push(`a.customer_id = $${params.length}`);
    }
    return this.db.withInstitution(p.institutionId, async (c) =>
      (await c.query(`${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.days_past_due DESC, a.amount_due DESC LIMIT 500`, params)).rows,
    );
  }

  /** Synthèse par tranche de retard : nombre de dossiers et montant impayé (FCFA). */
  async summary(p: Principal) {
    return this.db.withInstitution(p.institutionId, async (c) =>
      (await c.query(
        `SELECT ${BUCKET_SQL} AS bucket, count(*)::int AS count,
                coalesce(sum(a.amount_due) FILTER (WHERE a.currency = 'XOF'), 0)::text AS amount,
                count(*) FILTER (WHERE a.status = 'PROMISE' AND a.promise_date < current_date)::int AS broken
         FROM arrears a WHERE a.status IN ('OPEN', 'PROMISE') GROUP BY 1`,
      )).rows,
    );
  }

  get(p: Principal, id: string) {
    return this.db.withInstitution(p.institutionId, (c) => this.load(c, id));
  }

  /** Relance ou promesse de paiement. Une promesse met le dossier en attente jusqu'à la date promise. */
  async act(p: Principal, id: string, input: { kind: (typeof ACTION_KINDS)[number]; text: string | null; promiseAmount: number | null; promiseDate: string | null }) {
    if (input.kind === 'PROMISE' && (input.promiseAmount === null || !input.promiseDate)) {
      throw new BadRequestException('Une promesse de paiement exige un montant (promiseAmount) et une date (promiseDate).');
    }
    if (input.kind !== 'PROMISE' && !input.text) throw new BadRequestException('Décrivez la relance (text).');
    return this.transition(p, id, ['OPEN', 'PROMISE'], async (c) => {
      await c.query(
        `INSERT INTO collection_actions (institution_id, arrear_id, kind, text, promise_amount, promise_date, actor)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [p.institutionId, id, input.kind, input.text, input.promiseAmount, input.promiseDate, p.username],
      );
      if (input.kind === 'PROMISE') {
        await c.query(`UPDATE arrears SET status = 'PROMISE', promise_amount = $2, promise_date = $3 WHERE id = $1`, [id, input.promiseAmount, input.promiseDate]);
      }
    });
  }

  /** Transmission au recouvrement contentieux : le dossier sort du recouvrement amiable. */
  escalate(p: Principal, id: string, reason: string) {
    return this.transition(p, id, ['OPEN', 'PROMISE'], async (c) => {
      await c.query(`UPDATE arrears SET status = 'ESCALATED' WHERE id = $1`, [id]);
      await c.query(`INSERT INTO collection_actions (institution_id, arrear_id, kind, text, actor) VALUES ($1, $2, 'ESCALATED', $3, $4)`, [
        p.institutionId, id, reason, p.username,
      ]);
      await this.audit.record(c, { institutionId: p.institutionId, actor: p.username, action: 'ESCALATE', entity: 'arrear', entityId: id });
    });
  }

  private async transition(p: Principal, id: string, allowed: string[], fn: (c: PoolClient) => Promise<unknown>) {
    if (!UUID.test(id)) throw new NotFoundException('Dossier introuvable.');
    return this.db.withInstitution(p.institutionId, async (c) => {
      const row = (await c.query('SELECT status FROM arrears WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!row) throw new NotFoundException('Dossier introuvable.');
      if (!allowed.includes(row.status)) throw new ConflictException('Ce dossier n’est plus en recouvrement amiable.');
      await fn(c);
      return this.load(c, id);
    });
  }

  private async load(c: PoolClient, id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Dossier introuvable.');
    const arrear = (await c.query(`${SELECT} WHERE a.id = $1`, [id])).rows[0];
    if (!arrear) throw new NotFoundException('Dossier introuvable.');
    const actions = (
      await c.query(
        `SELECT kind, text, promise_amount::text AS promise_amount, promise_date::text AS promise_date, actor, at
         FROM collection_actions WHERE arrear_id = $1 ORDER BY at DESC, id DESC`,
        [id],
      )
    ).rows;
    return { ...arrear, actions };
  }
}
