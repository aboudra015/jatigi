import { Injectable } from '@nestjs/common';
import { Principal } from '../auth/auth.types';
import { DbService } from '../db/db.service';

/** Prime ramenée à l'année (même règle que le module assurance). */
const ANNUAL = `p.premium_amount * CASE p.premium_frequency WHEN 'SEMIANNUAL' THEN 2 WHEN 'QUARTERLY' THEN 4 WHEN 'MONTHLY' THEN 12 ELSE 1 END`;

/** Clé d'agence : les clients sans agence sont regroupés sous « — ». */
const BRANCH = `coalesce(nullif(c.branch_code, ''), '—')`;

/** Taux en pourcentage arrondi à une décimale, ou null si le dénominateur est nul. */
export function rate(part: number, total: number): number | null {
  return total > 0 ? Math.round((part / total) * 1000) / 10 : null;
}

export interface BranchRow {
  branch: string;
  customers: number;
  deposits: string;
  pipeline: string;
  loans_approved: string;
  arrears: string;
  policies: number;
  open_complaints: number;
}

/**
 * Tableau de pilotage de la direction : un instantané par domaine, filtrable par agence.
 * Toutes les requêtes passent par la RLS : une institution ne voit que ses propres chiffres.
 */
@Injectable()
export class DashboardService {
  constructor(private readonly db: DbService) {}

  async overview(p: Principal, branch?: string) {
    // Filtre d'agence appliqué via le client rattaché à chaque objet.
    const params: unknown[] = [];
    let cf = 'true';
    if (branch) {
      params.push(branch);
      cf = `${BRANCH} = $1`;
    }
    return this.db.withInstitution(p.institutionId, async (c) => {
      const one = async (sql: string) => (await c.query(sql, params)).rows[0];

      const customers = await one(`
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE c.created_at >= now() - interval '30 days')::int AS new_30d,
               count(*) FILTER (WHERE c.kyc_status <> 'VALID' OR c.kyc_next_review_on < current_date)::int AS kyc_to_review,
               count(*) FILTER (WHERE c.risk_level = 'HIGH')::int AS high_risk,
               count(*) FILTER (WHERE c.marketing_opt_in)::int AS opted_in,
               (SELECT coalesce(sum(a.balance), 0) FROM accounts a JOIN customers c ON c.id = a.customer_id
                 WHERE a.status <> 'CLOSED' AND a.balance > 0 AND ${cf})::text AS deposits
        FROM customers c WHERE ${cf}`);

      const sales = await one(`
        SELECT count(*) FILTER (WHERE o.stage IN ('LEAD', 'QUALIFIED', 'PROPOSAL'))::int AS open,
               coalesce(sum(o.amount) FILTER (WHERE o.stage IN ('LEAD', 'QUALIFIED', 'PROPOSAL')), 0)::text AS pipeline,
               count(*) FILTER (WHERE o.stage = 'WON' AND o.closed_at >= date_trunc('month', now()))::int AS won_month,
               coalesce(sum(o.amount) FILTER (WHERE o.stage = 'WON' AND o.closed_at >= date_trunc('month', now())), 0)::text AS won_month_amount,
               count(*) FILTER (WHERE o.stage = 'WON' AND o.closed_at >= now() - interval '90 days')::int AS won_90d,
               count(*) FILTER (WHERE o.stage = 'LOST' AND o.closed_at >= now() - interval '90 days')::int AS lost_90d
        FROM opportunities o JOIN customers c ON c.id = o.customer_id WHERE ${cf}`);

      const credit = await one(`
        SELECT count(*) FILTER (WHERE l.status IN ('SUBMITTED', 'IN_REVIEW'))::int AS in_review,
               count(*) FILTER (WHERE l.status IN ('APPROVED', 'SENT_TO_SIB') AND l.decided_at >= date_trunc('month', now()))::int AS approved_month,
               coalesce(sum(l.amount) FILTER (WHERE l.status IN ('APPROVED', 'SENT_TO_SIB') AND l.decided_at >= date_trunc('month', now())), 0)::text AS approved_month_amount,
               count(*) FILTER (WHERE l.status = 'REJECTED' AND l.decided_at >= now() - interval '90 days')::int AS rejected_90d,
               count(*) FILTER (WHERE l.status IN ('APPROVED', 'SENT_TO_SIB') AND l.decided_at >= now() - interval '90 days')::int AS approved_90d,
               round(avg(extract(epoch FROM l.decided_at - l.submitted_at) / 86400)
                 FILTER (WHERE l.decided_at >= now() - interval '90 days' AND l.submitted_at IS NOT NULL)::numeric, 1)::text AS decision_days
        FROM loan_applications l JOIN customers c ON c.id = l.customer_id WHERE ${cf}`);

      const arrearsRows = (await c.query(`
        SELECT CASE WHEN r.days_past_due <= 30 THEN '1-30' WHEN r.days_past_due <= 60 THEN '31-60'
                    WHEN r.days_past_due <= 90 THEN '61-90' ELSE '90+' END AS bucket,
               count(*)::int AS count, sum(r.amount_due)::text AS amount
        FROM arrears r JOIN customers c ON c.id = r.customer_id
        WHERE r.status <> 'SETTLED' AND ${cf} GROUP BY 1 ORDER BY min(r.days_past_due)`, params)).rows;
      const arrearsExtra = await one(`
        SELECT count(*) FILTER (WHERE r.status = 'PROMISE' AND r.promise_date < current_date)::int AS broken_promises,
               count(*) FILTER (WHERE r.status = 'ESCALATED')::int AS escalated,
               count(*) FILTER (WHERE r.status = 'SETTLED' AND r.settled_at >= date_trunc('month', now()))::int AS settled_month
        FROM arrears r JOIN customers c ON c.id = r.customer_id WHERE ${cf}`);
      const BUCKETS = ['1-30', '31-60', '61-90', '90+'];
      const buckets = BUCKETS.map((b) => arrearsRows.find((r) => r.bucket === b) ?? { bucket: b, count: 0, amount: '0' });

      const insurance = await one(`
        SELECT count(*) FILTER (WHERE p.status = 'ACTIVE')::int AS active,
               coalesce(sum(${ANNUAL}) FILTER (WHERE p.status = 'ACTIVE'), 0)::text AS annual_premiums,
               count(*) FILTER (WHERE p.status = 'ACTIVE' AND p.premium_status <> 'UP_TO_DATE')::int AS premiums_due,
               count(*) FILTER (WHERE p.status = 'ACTIVE' AND p.end_date <= current_date + 60)::int AS renewals_60d,
               count(*) FILTER (WHERE p.status = 'ACTIVE' AND p.product = 'LOAN_INSURANCE')::int AS loan_insurance,
               (SELECT count(*) FROM loan_applications l JOIN customers c ON c.id = l.customer_id
                 WHERE l.status IN ('APPROVED', 'SENT_TO_SIB') AND ${cf}
                   AND NOT EXISTS (SELECT 1 FROM policies q WHERE q.loan_application_id = l.id AND q.status = 'ACTIVE'))::int AS uninsured_loans
        FROM policies p JOIN customers c ON c.id = p.customer_id WHERE ${cf}`);
      const claims = await one(`
        SELECT count(*) FILTER (WHERE k.status IN ('DECLARED', 'UNDER_REVIEW', 'ACCEPTED'))::int AS open,
               round(avg(current_date - k.declared_at::date) FILTER (WHERE k.status IN ('DECLARED', 'UNDER_REVIEW', 'ACCEPTED'))::numeric, 0)::int AS open_age_days,
               coalesce(sum(k.settled_amount) FILTER (WHERE k.settled_at >= date_trunc('year', now())), 0)::text AS settled_year
        FROM claims k JOIN customers c ON c.id = k.customer_id WHERE ${cf}`);

      const complaints = await one(`
        SELECT count(*) FILTER (WHERE k.status IN ('NEW', 'ACKNOWLEDGED'))::int AS open,
               count(*) FILTER (WHERE k.status IN ('NEW', 'ACKNOWLEDGED') AND k.response_due_at < now())::int AS overdue,
               count(*) FILTER (WHERE k.status = 'NEW' AND k.ack_due_at < now())::int AS ack_overdue,
               count(*) FILTER (WHERE k.closed_at >= now() - interval '90 days')::int AS closed_90d,
               count(*) FILTER (WHERE k.closed_at >= now() - interval '90 days' AND k.closed_at <= k.response_due_at)::int AS closed_in_time_90d
        FROM complaints k JOIN customers c ON c.id = k.customer_id WHERE ${cf}`);

      const branches = branch ? [] : await this.branches(c);

      return {
        branch: branch ?? null,
        generatedAt: new Date().toISOString(),
        customers,
        sales: { ...sales, win_rate_90d: rate(sales.won_90d, sales.won_90d + sales.lost_90d) },
        credit: { ...credit, approval_rate_90d: rate(credit.approved_90d, credit.approved_90d + credit.rejected_90d) },
        collections: {
          buckets,
          count: buckets.reduce((s, b) => s + b.count, 0),
          amount: buckets.reduce((s, b) => s + Number(b.amount), 0).toFixed(2),
          ...arrearsExtra,
        },
        insurance: {
          ...insurance,
          ...claims,
          // Sinistralité simplifiée : indemnités réglées dans l'année rapportées aux primes annuelles en vigueur.
          loss_ratio: rate(Number(claims.settled_year), Number(insurance.annual_premiums)),
        },
        complaints: { ...complaints, in_time_rate_90d: rate(complaints.closed_in_time_90d, complaints.closed_90d) },
        branches,
      };
    });
  }

  /** Comparatif des agences, une ligne par code agence (les clients sans agence sont regroupés). */
  private async branches(c: import('pg').PoolClient): Promise<BranchRow[]> {
    return (await c.query(`
      WITH cust AS (SELECT c.id, ${BRANCH} AS branch FROM customers c)
      SELECT cust.branch,
             count(*)::int AS customers,
             coalesce(sum((SELECT sum(a.balance) FROM accounts a WHERE a.customer_id = cust.id AND a.status <> 'CLOSED' AND a.balance > 0)), 0)::text AS deposits,
             coalesce(sum((SELECT sum(o.amount) FROM opportunities o WHERE o.customer_id = cust.id AND o.stage IN ('LEAD', 'QUALIFIED', 'PROPOSAL'))), 0)::text AS pipeline,
             coalesce(sum((SELECT sum(l.amount) FROM loan_applications l WHERE l.customer_id = cust.id AND l.status IN ('APPROVED', 'SENT_TO_SIB')
                              AND l.decided_at >= date_trunc('year', now()))), 0)::text AS loans_approved,
             coalesce(sum((SELECT sum(r.amount_due) FROM arrears r WHERE r.customer_id = cust.id AND r.status <> 'SETTLED')), 0)::text AS arrears,
             coalesce(sum((SELECT count(*) FROM policies p WHERE p.customer_id = cust.id AND p.status = 'ACTIVE')), 0)::int AS policies,
             coalesce(sum((SELECT count(*) FROM complaints k WHERE k.customer_id = cust.id AND k.status IN ('NEW', 'ACKNOWLEDGED'))), 0)::int AS open_complaints
      FROM cust GROUP BY cust.branch ORDER BY count(*) DESC, cust.branch`)).rows;
  }

  async branchCodes(p: Principal): Promise<string[]> {
    return this.db.withInstitution(p.institutionId, async (c) =>
      (await c.query(`SELECT DISTINCT ${BRANCH} AS b FROM customers c ORDER BY 1`)).rows.map((r) => r.b),
    );
  }
}
