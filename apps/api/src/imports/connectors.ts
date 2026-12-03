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

/*
 * « amplitude-bk » : extractions calquées sur les tables d'Amplitude (Sopra Banking) — BKCLI pour les clients,
 * BKCOM pour les comptes, dossiers et échéances de prêt pour les impayés — avec leurs noms de champs courts
 * (cli, nom, pre, ncp, sde…). Le fichier suit la forme d'un UNLOAD Informix : séparateur « | » y compris en fin de
 * ligne, Latin-1, dates JJ/MM/AAAA, montants à point décimal, devises en code ISO numérique (952 = XOF).
 * Une ligne d'en-tête est ajoutée par le script d'extraction (docs/connecteurs/amplitude-extraction.sql).
 *
 * À VALIDER avec la DSI de BOA-Mali : ces noms viennent de la structure usuelle d'Amplitude, pas d'une
 * documentation de la banque. Les codes (tcli, cfe, ife) et les colonnes calculées (tel, email, seg, etat,
 * mimp, nbj) varient selon la version et le paramétrage. Seul ce fichier changera.
 */
const AMPLITUDE_CURRENCIES = { '952': 'XOF', '950': 'XAF', '978': 'EUR', '840': 'USD', XOF: 'XOF', EUR: 'EUR', USD: 'USD' };

const amplitudeBkCustomers: DatasetMapping = {
  delimiter: '|',
  encoding: 'latin1',
  defaultDialCode: '223',
  fields: {
    external_ref: { column: 'cli', required: true },
    // tcli : 1 personne physique, 2 personne morale, 3 entrepreneur individuel (traité comme une personne).
    kind: { column: 'tcli', required: true, values: { '1': 'PERSON', '2': 'COMPANY', '3': 'PERSON' } },
    last_name: { column: 'nom', transforms: ['upper'] },
    first_name: { column: 'pre' },
    company_name: { column: 'rso' },
    birth_date: { column: 'dna', transforms: ['date_dmy'] },
    branch_code: { column: 'age', required: true },
    phone: { column: 'tel', transforms: ['phone'] },
    email: { column: 'email', transforms: ['email'] },
    segment: { column: 'seg', transforms: ['upper'] },
  },
};

const amplitudeBkAccounts: DatasetMapping = {
  delimiter: '|',
  encoding: 'latin1',
  fields: {
    external_ref: { column: 'ncp', required: true },
    customer_ref: { column: 'cli', required: true },
    product_code: { column: 'cpro', required: true },
    currency: { column: 'dev', values: AMPLITUDE_CURRENCIES, default: '952' },
    balance: { column: 'sde', transforms: ['decimal'] },
    // etat : calculé à l'extraction depuis cfe (compte clôturé) et ife (interdit / bloqué).
    status: { column: 'etat', required: true, transforms: ['upper'], values: { O: 'OPEN', B: 'BLOCKED', C: 'CLOSED' } },
    opened_at: { column: 'dou', transforms: ['date_dmy'] },
  },
};

const amplitudeBkArrears: DatasetMapping = {
  delimiter: '|',
  encoding: 'latin1',
  fields: {
    account_ref: { column: 'ncp', required: true },
    amount_due: { column: 'mimp', required: true, transforms: ['decimal'] },
    currency: { column: 'dev', values: AMPLITUDE_CURRENCIES, default: '952' },
    days_past_due: { column: 'nbj', required: true, transforms: ['integer'] },
  },
};

export const CONNECTORS: ConnectorDefinition[] = [
  generic,
  {
    id: 'amplitude-exemple',
    label: 'Amplitude (exemple fictif)',
    datasets: { customers: amplitudeCustomers, accounts: amplitudeAccounts, arrears: amplitudeArrears },
  },
  {
    id: 'amplitude-bk',
    label: 'Amplitude — tables BK (à valider avec la banque)',
    datasets: { customers: amplitudeBkCustomers, accounts: amplitudeBkAccounts, arrears: amplitudeBkArrears },
  },
];

export function findConnector(id: string): ConnectorDefinition | undefined {
  return CONNECTORS.find((c) => c.id === id);
}
