import { readFileSync } from 'fs';
import { join } from 'path';
import { findConnector } from './connectors';
import { applyTransform, FileFormatError, mapRecord, parseFile } from './mapping';

const amplitude = findConnector('amplitude-exemple')!;
const samples = join(__dirname, '..', '..', 'samples');

describe('transformations', () => {
  const ml = { defaultDialCode: '223' };

  it('convertit les dates JJ/MM/AAAA et refuse les dates impossibles', () => {
    expect(applyTransform('12/04/1988', 'date_dmy', ml)).toBe('1988-04-12');
    expect(applyTransform('29/02/2024', 'date_dmy', ml)).toBe('2024-02-29');
    expect(() => applyTransform('29/02/1990', 'date_dmy', ml)).toThrow('date invalide');
    expect(() => applyTransform('1988-04-12', 'date_dmy', ml)).toThrow('JJ/MM/AAAA');
  });

  it('lit les montants au format français, espaces insécables compris', () => {
    expect(applyTransform('1 250 000,50', 'decimal_fr', ml)).toBe('1250000.50');
    expect(applyTransform('1 250 000,50', 'decimal_fr', ml)).toBe('1250000.50');
    expect(applyTransform('-45 000,00', 'decimal_fr', ml)).toBe('-45000.00');
    expect(() => applyTransform('abc', 'decimal_fr', ml)).toThrow('montant invalide');
  });

  it('normalise les téléphones maliens au format international', () => {
    expect(applyTransform('76 12 34 56', 'phone', ml)).toBe('+22376123456');
    expect(applyTransform('+223 66 45 78 90', 'phone', ml)).toBe('+22366457890');
    expect(applyTransform('0022370000000', 'phone', ml)).toBe('+22370000000');
    expect(applyTransform('22370000000', 'phone', ml)).toBe('+22370000000');
    expect(applyTransform('+221 77 123 45 67', 'phone', ml)).toBe('+221771234567');
    expect(() => applyTransform('123', 'phone', ml)).toThrow('téléphone invalide');
  });
});

describe('mapRecord', () => {
  const mapping = amplitude.datasets.customers!;
  const base = {
    CLI_NUM: '1', CLI_TYPE: 'p', CLI_NOM: 'Traoré', CLI_PRENOM: 'Awa', CLI_RAISON_SOCIALE: '', CLI_DATE_NAISS: '',
    CLI_TEL: '', CLI_EMAIL: '', CLI_AGENCE: 'AG01', CLI_SEGMENT: 'part', CLI_STATUT_KYC: '',
  };

  it('applique codes, majuscules et valeurs par défaut', () => {
    const { value, errors } = mapRecord(base, mapping);
    expect(errors).toEqual([]);
    expect(value).toMatchObject({ kind: 'PERSON', last_name: 'TRAORÉ', segment: 'PART', kyc_status: 'PENDING', phone: null });
  });

  it('signale toutes les erreurs de la ligne', () => {
    const { value, errors } = mapRecord({ ...base, CLI_NUM: '', CLI_TYPE: 'X', CLI_EMAIL: 'pas-un-mail' }, mapping);
    expect(value).toBeUndefined();
    expect(errors).toHaveLength(3);
    expect(errors.join(' ')).toMatch(/CLI_NUM.*obligatoire/);
    expect(errors.join(' ')).toMatch(/code inconnu « X »/);
  });
});

describe('parseFile (jeu d’exemple Amplitude fictif)', () => {
  it('lit le fichier clients Latin-1 et isole les lignes en erreur', () => {
    const parsed = parseFile(readFileSync(join(samples, 'amplitude-exemple_CLIENTS_20261201.csv')), amplitude.datasets.customers!);
    expect(parsed.total).toBe(8);
    expect(parsed.rows.map((r) => r.value.external_ref)).toEqual(['0010001', '0010002', '0010003', '0010006', '0010008']);
    expect(parsed.rows[2].value.company_name).toBe('Sahel Négoce SARL');
    expect(parsed.errors.map((e) => e.line)).toEqual([5, 6, 8]);
  });

  it('refuse un fichier dont il manque des colonnes', () => {
    const bad = Buffer.from('CLI_NUM;CLI_NOM\n1;X\n', 'latin1');
    expect(() => parseFile(bad, amplitude.datasets.customers!)).toThrow(FileFormatError);
  });
});

describe('connecteur amplitude-bk (tables BK, UNLOAD Informix)', () => {
  const bk = findConnector('amplitude-bk')!;
  const read = (f: string) => readFileSync(join(samples, `amplitude-bk_${f}_20261201.unl`));

  it('lit les clients BKCLI : séparateur « | » final, Latin-1, codes tcli', () => {
    const parsed = parseFile(read('CLIENTS'), bk.datasets.customers!);
    expect(parsed.total).toBe(6);
    expect(parsed.rows.map((r) => r.value.external_ref)).toEqual(['0010001', '0010002', '0010003', '0010006']);
    expect(parsed.rows[0].value).toMatchObject({ kind: 'PERSON', last_name: 'TRAORÉ', phone: '+22376123456', branch_code: '00101' });
    expect(parsed.rows[2].value).toMatchObject({ kind: 'COMPANY', company_name: 'Sahel Négoce SARL' });
    expect(parsed.rows[3].value.kind).toBe('PERSON'); // tcli 3 : entrepreneur individuel
    expect(parsed.errors.map((e) => e.line)).toEqual([5, 6]); // 31/02 impossible ; tcli 9 inconnu
  });

  it('lit les comptes BKCOM : devise ISO numérique, solde débiteur, état calculé', () => {
    const parsed = parseFile(read('COMPTES'), bk.datasets.accounts!);
    expect(parsed.rows).toHaveLength(6);
    expect(parsed.rows[2].value).toMatchObject({ balance: '-185000.00', status: 'BLOCKED', currency: 'XOF' });
    expect(parsed.rows[4].value.currency).toBe('EUR');
    expect(parsed.rows[5].value.status).toBe('CLOSED');
    expect(parsed.errors).toEqual([{ line: 8, message: expect.stringContaining('code inconnu « 999 »') }]);
  });

  it('lit les impayés et isole un montant illisible', () => {
    const parsed = parseFile(read('IMPAYES'), bk.datasets.arrears!);
    expect(parsed.rows.map((r) => r.value.days_past_due)).toEqual(['35', '95']);
    expect(parsed.errors.map((e) => e.line)).toEqual([4]);
  });
});
