import { DEFAULT_SETTINGS } from '../settings/settings.service';
import { nextReviewMonths } from './kyc.service';

describe('nextReviewMonths', () => {
  it('fixe la prochaine revue selon le risque', () => {
    expect(nextReviewMonths({ decision: 'VALID', riskLevel: 'LOW', pep: false }, DEFAULT_SETTINGS)).toBe(36);
    expect(nextReviewMonths({ decision: 'VALID', riskLevel: 'MEDIUM', pep: false }, DEFAULT_SETTINGS)).toBe(24);
    expect(nextReviewMonths({ decision: 'VALID', riskLevel: 'HIGH', pep: false }, DEFAULT_SETTINGS)).toBe(12);
  });
  it('traite une PPE comme un risque élevé', () => {
    expect(nextReviewMonths({ decision: 'VALID', riskLevel: 'LOW', pep: true }, DEFAULT_SETTINGS)).toBe(12);
  });
  it('remet immédiatement en revue un dossier non validé', () => {
    expect(nextReviewMonths({ decision: 'PENDING', riskLevel: 'LOW', pep: false }, DEFAULT_SETTINGS)).toBe(0);
    expect(nextReviewMonths({ decision: 'EXPIRED', riskLevel: 'HIGH', pep: true }, DEFAULT_SETTINGS)).toBe(0);
  });
});
