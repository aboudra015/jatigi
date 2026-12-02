/**
 * Tests de bout en bout sur un vrai PostgreSQL : authentification par jeton signé (comme Keycloak),
 * import des fichiers d'exemple, consultation, et surtout isolation stricte entre institutions.
 *
 * Variables : DATABASE_ADMIN_URL (rôle propriétaire, NON superutilisateur) et DATABASE_URL (rôle jatigi_app).
 * ATTENTION : le schéma public de la base de test est entièrement recréé.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'fs';
import { createLocalJWKSet, exportJWK, generateKeyPair, KeyLike, SignJWT } from 'jose';
import { join } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import { migrate } from '../scripts/migrate';
import { AppModule } from '../src/app.module';
import { loadConfig } from '../src/config';

const ADMIN_URL = process.env.DATABASE_ADMIN_URL!;
const APP_URL = process.env.DATABASE_URL!;
const ISSUER = 'http://keycloak.test/realms/jatigi';
const AUDIENCE = 'jatigi-api';
const samples = join(__dirname, '..', 'samples');
const CLIENTS = 'amplitude-exemple_CLIENTS_20261201.csv';
const COMPTES = 'amplitude-exemple_COMPTES_20261201.csv';

let app: INestApplication;
let privateKey: KeyLike;
let admin: Client;

async function token(institution: string, roles: string[], opts: { key?: KeyLike; audience?: string } = {}) {
  return new SignJWT({ institution, preferred_username: `user-${roles[0] ?? 'none'}`, realm_access: { roles } })
    .setProtectedHeader({ alg: 'RS256', kid: 'test' })
    .setSubject('u-1')
    .setIssuer(ISSUER)
    .setAudience(opts.audience ?? AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(opts.key ?? privateKey);
}

const as = async (institution: string, ...roles: string[]) => `Bearer ${await token(institution, roles)}`;

/** Lecture directe en base, dans le périmètre d'une institution (la RLS s'applique aussi au propriétaire). */
async function dbAs(code: string, sql: string, params: unknown[] = []) {
  await admin.query("SELECT set_config('app.institution_id', (SELECT id::text FROM institutions WHERE code = $1), false)", [code]);
  try {
    return (await admin.query(sql, params)).rows;
  } finally {
    await admin.query("SELECT set_config('app.institution_id', '', false)");
  }
}

beforeAll(async () => {
  if (!ADMIN_URL || !APP_URL) throw new Error('DATABASE_ADMIN_URL et DATABASE_URL sont obligatoires.');
  admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  const { rows } = await admin.query('SELECT rolsuper FROM pg_roles WHERE rolname = current_user');
  if (rows[0].rolsuper) throw new Error('Le rôle propriétaire ne doit pas être superutilisateur : la RLS ne serait pas testée.');
  await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(ADMIN_URL, 'jatigi_app', () => undefined);
  await admin.query(`INSERT INTO institutions (code, name, kind, country, sib_type) VALUES
    ('BOA-ML', 'Bank of Africa – Mali (pilote)', 'BANK', 'ML', 'AMPLITUDE'),
    ('AUTRE-ML', 'Autre institution de test', 'INSURER', 'ML', 'OTHER')`);

  const keys = await generateKeyPair('RS256');
  privateKey = keys.privateKey;
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'test', alg: 'RS256' };
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: APP_URL,
    AUTH_MODE: 'keycloak',
    KEYCLOAK_ISSUER: ISSUER,
    KEYCLOAK_AUDIENCE: AUDIENCE,
    IMPORT_MODE: 'inline',
    IMPORT_DIR: '/tmp/jatigi-e2e-imports',
  });
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.register({ config, jwks: createLocalJWKSet({ keys: [jwk] }) })],
  }).compile();
  app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  await app.init();
});

afterAll(async () => {
  await app?.close();
  await admin?.end();
});

const upload = async (auth: string, connector: string, dataset: string, file: string, content?: Buffer) =>
  request(app.getHttpServer())
    .post(`/api/v1/imports/${connector}/${dataset}`)
    .set('Authorization', auth)
    .attach('file', content ?? readFileSync(join(samples, file)), file);

describe('santé et authentification', () => {
  it('GET /health est public', async () => {
    await request(app.getHttpServer()).get('/health').expect(200, { status: 'ok', database: 'ok' });
  });

  it('GET /api/v1 présente le service sans authentification', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1').expect(200);
    expect(res.body).toMatchObject({ service: 'Jatigi API', health: '/health' });
  });

  it('expose le mode de connexion sans secret', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/auth/config').expect(200);
    expect(res.body).toEqual({ mode: 'keycloak', keycloak: { authority: ISSUER, clientId: 'jatigi-web' } });
  });

  it('refuse une requête sans jeton', async () => {
    await request(app.getHttpServer()).get('/api/v1/customers').expect(401);
  });

  it('refuse un jeton signé par une autre clé', async () => {
    const other = await generateKeyPair('RS256');
    const t = await token('BOA-ML', ['charge-clientele'], { key: other.privateKey });
    await request(app.getHttpServer()).get('/api/v1/customers').set('Authorization', `Bearer ${t}`).expect(401);
  });

  it('refuse un jeton destiné à une autre application', async () => {
    const t = await token('BOA-ML', ['charge-clientele'], { audience: 'autre-api' });
    await request(app.getHttpServer()).get('/api/v1/customers').set('Authorization', `Bearer ${t}`).expect(401);
  });

  it('refuse une institution inconnue', async () => {
    await request(app.getHttpServer()).get('/api/v1/customers').set('Authorization', await as('INCONNUE', 'charge-clientele')).expect(403);
  });

  it('réserve les imports aux administrateurs', async () => {
    const res = await upload(await as('BOA-ML', 'charge-clientele'), 'amplitude-exemple', 'customers', CLIENTS);
    expect(res.status).toBe(403);
  });
});

describe('import des arrêtés (format Amplitude fictif)', () => {
  let customersRunId: string;

  it('importe les clients et détaille les lignes en erreur', async () => {
    const res = await upload(await as('BOA-ML', 'jatigi-admin'), 'amplitude-exemple', 'customers', CLIENTS);
    expect(res.status).toBe(202);
    expect(res.body.duplicate).toBe(false);
    const run = res.body.run;
    customersRunId = run.id;
    expect(run).toMatchObject({ status: 'DONE_WITH_ERRORS', rows_total: 8, rows_ok: 4, rows_error: 4 });
    expect(run.errors.map((e: { line: number }) => e.line)).toEqual([5, 6, 7, 8]);
    expect(run.errors[2].message).toBe('Personne physique sans nom');
  });

  it('ne réimporte pas un fichier identique', async () => {
    const res = await upload(await as('BOA-ML', 'jatigi-admin'), 'amplitude-exemple', 'customers', CLIENTS);
    expect(res.body.duplicate).toBe(true);
    expect(res.body.run.id).toBe(customersRunId);
  });

  it('importe les comptes et rattache chaque compte à son client', async () => {
    const res = await upload(await as('BOA-ML', 'jatigi-admin'), 'amplitude-exemple', 'accounts', COMPTES);
    expect(res.body.run).toMatchObject({ status: 'DONE_WITH_ERRORS', rows_total: 7, rows_ok: 5, rows_error: 2 });
    expect(res.body.run.errors[1].message).toMatch(/Client 0099999 inconnu/);
  });

  it('met à jour un client lors d’un arrêté plus récent', async () => {
    const newer = readFileSync(join(samples, CLIENTS)).toString('latin1').replace('76 12 34 56', '76 99 99 99');
    await upload(await as('BOA-ML', 'jatigi-admin'), 'amplitude-exemple', 'customers', 'CLIENTS_20261202.csv', Buffer.from(newer, 'latin1'));
    expect(await admin.query('SELECT count(*)::int AS n FROM customers').then((r) => r.rows[0].n)).toBe(0); // sans périmètre : rien
    const rows = await dbAs('BOA-ML', "SELECT phone FROM customers WHERE external_ref = '0010001'");
    expect(rows[0].phone).toBe('+22376999999');
  });

  it('marque en échec un fichier dont les colonnes ne correspondent pas', async () => {
    const res = await upload(await as('BOA-ML', 'jatigi-admin'), 'amplitude-exemple', 'customers', 'faux.csv', Buffer.from('A;B\n1;2\n'));
    expect(res.body.run.status).toBe('FAILED');
    expect(res.body.run.errors[0].message).toMatch(/Colonnes absentes/);
  });

  it('liste l’historique des imports, le plus récent en premier', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/imports')
      .set('Authorization', await as('BOA-ML', 'conformite'))
      .expect(200);
    expect(res.body.length).toBe(4);
    expect(res.body[0].file_name).toBe('faux.csv');
    expect(res.body[0].errors).toBeUndefined();
  });

  it('permet à la conformité de suivre un import', async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/imports/${customersRunId}`)
      .set('Authorization', await as('BOA-ML', 'conformite'))
      .expect(200);
    expect(res.body.rows_ok).toBe(4);
  });
});

describe('consultation et isolation entre institutions', () => {
  let traoreId: string;

  it('recherche un client par nom', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/customers?q=traor')
      .set('Authorization', await as('BOA-ML', 'charge-clientele'))
      .expect(200);
    expect(res.body.total).toBe(1);
    traoreId = res.body.items[0].id;
    expect(res.body.items[0]).toMatchObject({ last_name: 'TRAORÉ', first_name: 'Aminata', kyc_status: 'VALID' });
  });

  it('affiche la fiche 360° avec les comptes et trace la consultation', async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/customers/${traoreId}`)
      .set('Authorization', await as('BOA-ML', 'charge-clientele'))
      .expect(200);
    expect(res.body.accounts).toHaveLength(2);
    expect(res.body.accounts[0]).toMatchObject({ product_code: 'CPTCOUR', balance: '1250000.50', currency: 'XOF', status: 'OPEN' });
    const audit = await dbAs('BOA-ML', "SELECT actor FROM audit_log WHERE action = 'VIEW' AND entity_id = $1", [traoreId]);
    expect(audit).toEqual([{ actor: 'user-charge-clientele' }]);
  });

  it('ne montre rien des clients BOA à une autre institution', async () => {
    const auth = await as('AUTRE-ML', 'charge-clientele');
    const list = await request(app.getHttpServer()).get('/api/v1/customers').set('Authorization', auth).expect(200);
    expect(list.body.total).toBe(0);
    await request(app.getHttpServer()).get(`/api/v1/customers/${traoreId}`).set('Authorization', auth).expect(404);
  });

  it('bloque au niveau PostgreSQL une connexion applicative sans institution', async () => {
    const appClient = new Client({ connectionString: APP_URL });
    await appClient.connect();
    try {
      expect((await appClient.query('SELECT count(*)::int AS n FROM customers')).rows[0].n).toBe(0);
      await expect(appClient.query('DELETE FROM audit_log')).rejects.toThrow(/permission denied/);
    } finally {
      await appClient.end();
    }
  });
});
