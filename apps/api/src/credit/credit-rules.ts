/**
 * Règles métier du parcours crédit, sans base de données : testées unitairement.
 * Les listes de pièces sont un point de départ, à adapter à la politique de crédit de l'institution.
 */

export const LOAN_PRODUCTS = ['CONSUMER', 'SALARY_ADVANCE', 'SME', 'CAMPAIGN', 'MORTGAGE', 'OTHER'] as const;
export type LoanProduct = (typeof LOAN_PRODUCTS)[number];

export interface DocumentSpec {
  kind: string;
  label: string;
  required: boolean;
}

const ID = { kind: 'ID', label: 'Pièce d’identité en cours de validité', required: true };
const INCOME = { kind: 'INCOME', label: 'Trois derniers bulletins de salaire', required: true };
const EMPLOYER = { kind: 'EMPLOYER', label: 'Attestation de l’employeur ou domiciliation de salaire', required: true };
const STATEMENTS = { kind: 'STATEMENTS', label: 'Relevés de compte des six derniers mois', required: true };
const RCCM = { kind: 'RCCM', label: 'Registre du commerce (RCCM) et statuts', required: true };
const FINANCIALS = { kind: 'FINANCIALS', label: 'États financiers ou cahier de recettes', required: true };
const BUSINESS_PLAN = { kind: 'PLAN', label: 'Plan de financement ou devis', required: true };
const COLLATERAL = { kind: 'COLLATERAL', label: 'Garantie (titre foncier, caution, nantissement)', required: true };
const TITLE = { kind: 'TITLE', label: 'Titre foncier ou acte de propriété', required: true };
const INSURANCE = { kind: 'INSURANCE', label: 'Assurance décès-invalidité', required: false };

export const REQUIRED_DOCUMENTS: Record<LoanProduct, DocumentSpec[]> = {
  CONSUMER: [ID, INCOME, EMPLOYER, INSURANCE],
  SALARY_ADVANCE: [ID, INCOME],
  SME: [ID, RCCM, FINANCIALS, STATEMENTS, BUSINESS_PLAN, COLLATERAL, INSURANCE],
  CAMPAIGN: [ID, RCCM, STATEMENTS, BUSINESS_PLAN],
  MORTGAGE: [ID, INCOME, EMPLOYER, STATEMENTS, TITLE, { ...INSURANCE, required: true }],
  OTHER: [ID],
};

/** Mensualité d'un prêt amortissable à échéances constantes. Taux annuel en %, sans assurance ni frais. */
export function monthlyInstallment(amount: number, months: number, annualRatePct: number): number {
  const r = annualRatePct / 100 / 12;
  if (r === 0) return amount / months;
  return (amount * r) / (1 - Math.pow(1 + r, -months));
}

/**
 * Taux d'endettement après le nouveau prêt : (charges actuelles + nouvelle mensualité) / revenu mensuel.
 * Null si le revenu ou le taux n'est pas renseigné : on ne calcule pas sur une hypothèse.
 */
export function debtRatio(a: {
  amount: number;
  durationMonths: number;
  annualRatePct: number | null;
  monthlyIncome: number | null;
  existingMonthlyDebt: number;
}): { installment: number; ratio: number } | null {
  if (a.annualRatePct === null || !a.monthlyIncome) return null;
  const installment = monthlyInstallment(a.amount, a.durationMonths, a.annualRatePct);
  return { installment, ratio: (a.existingMonthlyDebt + installment) / a.monthlyIncome };
}
