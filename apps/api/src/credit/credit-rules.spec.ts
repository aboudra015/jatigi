import { debtRatio, monthlyInstallment, REQUIRED_DOCUMENTS } from './credit-rules';

describe('règles du parcours crédit', () => {
  it('calcule la mensualité d’un prêt amortissable', () => {
    // 1 200 000 FCFA sur 12 mois à 12 % : mensualité classique de 106 618,55.
    expect(monthlyInstallment(1_200_000, 12, 12)).toBeCloseTo(106_618.55, 1);
    expect(monthlyInstallment(1_200_000, 12, 0)).toBe(100_000);
  });

  it('calcule le taux d’endettement après le nouveau prêt', () => {
    const r = debtRatio({ amount: 1_200_000, durationMonths: 12, annualRatePct: 12, monthlyIncome: 400_000, existingMonthlyDebt: 20_000 })!;
    expect(r.ratio).toBeCloseTo((20_000 + 106_618.55) / 400_000, 4);
  });

  it('ne calcule rien sans revenu ni taux', () => {
    expect(debtRatio({ amount: 1, durationMonths: 1, annualRatePct: null, monthlyIncome: 1, existingMonthlyDebt: 0 })).toBeNull();
    expect(debtRatio({ amount: 1, durationMonths: 1, annualRatePct: 10, monthlyIncome: null, existingMonthlyDebt: 0 })).toBeNull();
  });

  it('exige l’assurance décès-invalidité pour l’immobilier seulement', () => {
    expect(REQUIRED_DOCUMENTS.MORTGAGE.find((d) => d.kind === 'INSURANCE')?.required).toBe(true);
    expect(REQUIRED_DOCUMENTS.CONSUMER.find((d) => d.kind === 'INSURANCE')?.required).toBe(false);
  });
});
