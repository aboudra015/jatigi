import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { Principal } from '../auth/auth.types';
import { UUID } from '../common/body';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';

export const KYC_DECISIONS = ['VALID', 'PENDING', 'EXPIRED'] as const;
export const RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH'] as const;

export interface KycReviewInput {
  decision: (typeof KYC_DECISIONS)[number];
  riskLevel: (typeof RISK_LEVELS)[number];
  pep: boolean;
  notes: string;
}

/** Échéance de la prochaine revue : un dossier non validé est à revoir tout de suite ; une PPE est traitée en risque élevé. */
export function nextReviewMonths(input: Pick<KycReviewInput, 'decision' | 'riskLevel' | 'pep'>, s: {
  kyc_review_months_low: number;
  kyc_review_months_medium: number;
  kyc_review_months_high: number;
}): number {
  if (input.decision !== 'VALID') return 0;
  if (input.pep || input.riskLevel === 'HIGH') return s.kyc_review_months_high;
  return input.riskLevel === 'MEDIUM' ? s.kyc_review_months_medium : s.kyc_review_months_low;
}

@Injectable()
export class KycService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly settings: SettingsService) {}

  async review(principal: Principal, customerId: string, input: KycReviewInput) {
    if (!UUID.test(customerId)) throw new NotFoundException('Client introuvable.');
    return this.db.withInstitution(principal.institutionId, async (c) => {
      const exists = (await c.query('SELECT 1 FROM customers WHERE id = $1 FOR UPDATE', [customerId])).rowCount;
      if (!exists) throw new NotFoundException('Client introuvable.');
      const months = nextReviewMonths(input, await this.settings.get(c));
      const review = (
        await c.query(
          `INSERT INTO kyc_reviews (institution_id, customer_id, decision, risk_level, pep, notes, next_review_on, reviewed_by)
           VALUES ($1, $2, $3, $4, $5, $6, (current_date + make_interval(months => $7))::date, $8)
           RETURNING id, decision, risk_level, pep, notes, next_review_on::text AS next_review_on, reviewed_by, created_at`,
          [principal.institutionId, customerId, input.decision, input.riskLevel, input.pep, input.notes, months, principal.username],
        )
      ).rows[0];
      await c.query(
        `UPDATE customers SET kyc_status = $2, risk_level = $3, pep = $4, kyc_reviewed_at = now(),
           kyc_next_review_on = $5::date, updated_at = now() WHERE id = $1`,
        [customerId, input.decision, input.riskLevel, input.pep, review.next_review_on],
      );
      await this.audit.record(c, {
        institutionId: principal.institutionId,
        actor: principal.username,
        action: 'KYC_REVIEW',
        entity: 'customer',
        entityId: customerId,
        details: { decision: input.decision, risk: input.riskLevel, pep: input.pep },
      });
      return review;
    });
  }

  async history(principal: Principal, customerId: string) {
    if (!UUID.test(customerId)) throw new NotFoundException('Client introuvable.');
    return this.db.withInstitution(principal.institutionId, async (c) =>
      (await c.query(
        `SELECT id, decision, risk_level, pep, notes, next_review_on::text AS next_review_on, reviewed_by, created_at
         FROM kyc_reviews WHERE customer_id = $1 ORDER BY created_at DESC`,
        [customerId],
      )).rows,
    );
  }

  /**
   * Liste de travail de la conformité : dossiers non validés, revues échues ou à échoir dans les 30 jours,
   * et PPE ou risque élevé jamais revus dans Jatigi. Les plus urgents en premier.
   */
  async worklist(principal: Principal) {
    return this.db.withInstitution(principal.institutionId, async (c) =>
      (await c.query(
        `SELECT id, external_ref, kind, first_name, last_name, company_name, kyc_status, risk_level, pep,
                kyc_next_review_on::text AS kyc_next_review_on, kyc_reviewed_at,
                CASE
                  WHEN kyc_status = 'EXPIRED' THEN 'EXPIRED'
                  WHEN kyc_next_review_on < current_date THEN 'OVERDUE'
                  WHEN kyc_status = 'PENDING' THEN 'PENDING'
                  WHEN kyc_reviewed_at IS NULL THEN 'NEVER_REVIEWED'
                  ELSE 'DUE_SOON'
                END AS reason
         FROM customers
         WHERE kyc_status <> 'VALID'
            OR kyc_next_review_on <= current_date + 30
            OR ((pep OR risk_level = 'HIGH') AND kyc_reviewed_at IS NULL)
         ORDER BY CASE kyc_status WHEN 'EXPIRED' THEN 0 WHEN 'PENDING' THEN 1 ELSE 2 END,
                  kyc_next_review_on NULLS FIRST, lower(coalesce(last_name, company_name))
         LIMIT 500`,
      )).rows,
    );
  }
}
