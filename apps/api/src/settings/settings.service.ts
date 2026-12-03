import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';

export interface InstitutionSettings {
  complaint_ack_days: number;
  complaint_response_days: number;
  kyc_review_months_low: number;
  kyc_review_months_medium: number;
  kyc_review_months_high: number;
}

/**
 * Valeurs par défaut quand l'institution n'a rien paramétré.
 * À aligner sur la circulaire de la Commission bancaire sur les réclamations et sur la politique KYC interne.
 */
export const DEFAULT_SETTINGS: InstitutionSettings = {
  complaint_ack_days: 2,
  complaint_response_days: 30,
  kyc_review_months_low: 36,
  kyc_review_months_medium: 24,
  kyc_review_months_high: 12,
};

@Injectable()
export class SettingsService {
  /** Lit les réglages dans la transaction courante (la RLS limite à l'institution). */
  async get(c: PoolClient): Promise<InstitutionSettings> {
    const row = (await c.query('SELECT * FROM institution_settings LIMIT 1')).rows[0];
    return row ? { ...DEFAULT_SETTINGS, ...row } : DEFAULT_SETTINGS;
  }
}
