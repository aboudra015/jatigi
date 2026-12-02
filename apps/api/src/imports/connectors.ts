/**
 * Connecteurs fichier disponibles.
 *
 * IMPORTANT — « amplitude-exemple » est un format FICTIF, inspiré de la forme habituelle d'un arrêté
 * de fin de journée (séparateur « ; », dates JJ/MM/AAAA, montants à virgule, encodage Latin-1).
 * Il ne reproduit pas un export réel d'Amplitude. Il sera remplacé par le format réel fourni par
 * la DSI de BOA-Mali pendant le cadrage : seul ce fichier de configuration changera.
 */
import { ConnectorDefinition, DatasetMapping } from './mapping';

const generic: ConnectorDefinition = {
  id: 'generique',
  label: 'Format générique Jatigi',
  datasets: {
    customers: {
      delimiter: ';',
      encoding: 'utf8',
      defaultDialCode: '223',
      fields: {
        external_ref: { column: 'external_ref', required: true, transforms: ['trim'] },
        kind: { column: 'kind', required: true, transforms: ['upper'], values: { PERSON: 'PERSON', COMPANY: 'COMPANY' } },
        first_name: { column: 'first_name' },
        last_name: { column: 'last_name' },
        company_name: { column: 'company_name' },
        birth_date: { column: 'birth_date', transforms: ['date_iso'] },
        phone: { column: 'phone', transforms: ['phone'] },
        email: { column: 'email', transforms: ['email'] },
        branch_code: { column: 'branch_code' },
        segment: { column: 'segment' },
        kyc_status: { column: 'kyc_status', transforms: ['upper'], values: { PENDING: 'PENDING', VALID: 'VALID', EXPIRED: 'EXPIRED' } },
      },
    },
    accounts: {
      delimiter: ';',
      encoding: 'utf8',
      fields: {
        external_ref: { column: 'external_ref', required: true },
        customer_ref: { column: 'customer_ref', required: true },
        product_code: { column: 'product_code', required: true },
        currency: { column: 'currency', transforms: ['upper'], default: 'XOF' },
        balance: { column: 'balance', transforms: ['decimal'] },
        status: { column: 'status', required: true, transforms: ['upper'], values: { OPEN: 'OPEN', BLOCKED: 'BLOCKED', CLOSED: 'CLOSED' } },
        opened_at: { column: 'opened_at', transforms: ['date_iso'] },
      },
    },
    arrears: {
      delimiter: ';',
      encoding: 'utf8',
      fields: {
        account_ref: { column: 'account_ref', required: true },
        amount_due: { column: 'amount_due', required: true, transforms: ['decimal'] },
        currency: { column: 'currency', transforms: ['upper'], default: 'XOF' },
        days_past_due: { column: 'days_past_due', required: true, transforms: ['integer'] },
      },
    },
  },
};

const amplitudeCustomers: DatasetMapping = {
  delimiter: ';',
  encoding: 'latin1',
  defaultDialCode: '223',
  fields: {
    external_ref: { column: 'CLI_NUM', required: true },
    kind: { column: 'CLI_TYPE', required: true, transforms: ['upper'], values: { P: 'PERSON', M: 'COMPANY' } },
    first_name: { column: 'CLI_PRENOM' },
    last_name: { column: 'CLI_NOM', transforms: ['upper'] },
    company_name: { column: 'CLI_RAISON_SOCIALE' },
    birth_date: { column: 'CLI_DATE_NAISS', transforms: ['date_dmy'] },
    phone: { column: 'CLI_TEL', transforms: ['phone'] },
    email: { column: 'CLI_EMAIL', transforms: ['email'] },
    branch_code: { column: 'CLI_AGENCE' },
    segment: { column: 'CLI_SEGMENT', transforms: ['upper'] },
    kyc_status: { column: 'CLI_STATUT_KYC', transforms: ['upper'], values: { V: 'VALID', E: 'EXPIRED', A: 'PENDING' }, default: 'A' },
  },
};

const amplitudeAccounts: DatasetMapping = {
  delimiter: ';',
  encoding: 'latin1',
  fields: {
    external_ref: { column: 'CPT_NUM', required: true },
    customer_ref: { column: 'CLI_NUM', required: true },
    product_code: { column: 'CPT_PRODUIT', required: true },
    currency: { column: 'CPT_DEVISE', transforms: ['upper'], default: 'XOF' },
    balance: { column: 'CPT_SOLDE', transforms: ['decimal_fr'] },
    status: { column: 'CPT_ETAT', required: true, transforms: ['upper'], values: { OUV: 'OPEN', BLQ: 'BLOCKED', CLO: 'CLOSED' } },
    opened_at: { column: 'CPT_DATE_OUV', transforms: ['date_dmy'] },
  },
};

const amplitudeArrears: DatasetMapping = {
  delimiter: ';',
  encoding: 'latin1',
  fields: {
    account_ref: { column: 'CPT_NUM', required: true },
    amount_due: { column: 'MONTANT_IMPAYE', required: true, transforms: ['decimal_fr'] },
    currency: { column: 'CPT_DEVISE', transforms: ['upper'], default: 'XOF' },
    days_past_due: { column: 'NB_JOURS_RETARD', required: true, transforms: ['integer'] },
  },
};

export const CONNECTORS: ConnectorDefinition[] = [
  generic,
  {
    id: 'amplitude-exemple',
    label: 'Amplitude (exemple fictif)',
    datasets: { customers: amplitudeCustomers, accounts: amplitudeAccounts, arrears: amplitudeArrears },
  },
];

export function findConnector(id: string): ConnectorDefinition | undefined {
  return CONNECTORS.find((c) => c.id === id);
}
