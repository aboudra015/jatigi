/**
 * Tests de contrat de l'API Jatigi, sur un vrai PostgreSQL et le vrai binaire de l'API (boîte noire HTTP) :
 * authentification par jeton signé (comme Keycloak), imports, parcours métier, et surtout isolation entre institutions.
 *
 * Variables : DATABASE_ADMIN_URL (rôle propriétaire, NON superutilisateur), DATABASE_URL (rôle jatigi_app),
 * JATIGI_API_DLL (binaire de l'API, par défaut apps/api/bin/Debug/net10.0/Jatigi.Api.dll).
 * ATTENTION : le schéma public de la base de test est entièrement recréé.
 */
import { ChildProcess, spawn, spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { createServer, Server } from 'http';
import { exportJWK, generateKeyPair, KeyLike, SignJWT } from 'jose';
import { AddressInfo } from 'net';
import { join } from 'path';
import { Client } from 'pg';
import request from 'supertest';

const ADMIN_URL = process.env.DATABASE_ADMIN_URL!;
const WEBHOOK_TOKEN = 'jeton-de-rappel-pour-les-tests-e2e';
const APP_URL = process.env.DATABASE_URL!;
const API_DLL = process.env.JATIGI_API_DLL ?? join(__dirname, '..', '..', 'apps', 'api', 'bin', 'Debug', 'net10.0', 'Jatigi.Api.dll');
const API_DIR = join(__dirname, '..', '..', 'apps', 'api');
const ISSUER = 'http://keycloak.test/realms/jatigi';
const AUDIENCE = 'jatigi-api';
const KID = `test-${Date.now()}`;
const samples = join(API_DIR, 'samples');
const CLIENTS = 'amplitude-exemple_CLIENTS_20261201.csv';
const COMPTES = 'amplitude-exemple_COMPTES_20261201.csv';

let BASE = '';
let api: ChildProcess | undefined;
let jwksServer: Server;
let apiLog = '';
let privateKey: KeyLike;
let admin: Client;

async function token(institution: string, roles: string[], opts: { key?: KeyLike; audience?: string } = {}) {
  return new SignJWT({ institution, preferred_username: `user-${roles[0] ?? 'none'}`, realm_access: { roles } })
    .setProtectedHeader({ alg: 'RS256', kid: KID })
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

/** Un passage de la boucle d'envoi des campagnes (route réservée aux tests). */
const tick = () => request(BASE).post('/api/v1/_test/messaging/tick').expect(200);

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });

beforeAll(async () => {
  if (!ADMIN_URL || !APP_URL) throw new Error('DATABASE_ADMIN_URL et DATABASE_URL sont obligatoires.');
  admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  const { rows } = await admin.query('SELECT rolsuper FROM pg_roles WHERE rolname = current_user');
  if (rows[0].rolsuper) throw new Error('Le rôle propriétaire ne doit pas être superutilisateur : la RLS ne serait pas testée.');
  await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const env = { ...process.env, MIGRATIONS_DIR: join(API_DIR, 'migrations'), APP_DB_ROLE: 'jatigi_app' };
  const migrated = spawnSync('dotnet', [API_DLL, 'migrate'], { env, encoding: 'utf8' });
  if (migrated.status !== 0) throw new Error(`Migration en échec : ${migrated.stderr || migrated.stdout}`);
  await admin.query(`INSERT INTO institutions (code, name, kind, country, sib_type) VALUES
    ('BOA-ML', 'Bank of Africa – Mali (pilote)', 'BANK', 'ML', 'AMPLITUDE'),
    ('AUTRE-ML', 'Autre institution de test', 'INSURER', 'ML', 'OTHER')`);

  // Faux Keycloak : seul le jeu de clés publiques est servi.
  const keys = await generateKeyPair('RS256');
  privateKey = keys.privateKey;
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: KID, alg: 'RS256', use: 'sig' };
  jwksServer = createServer((_, res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk] })));
  await new Promise<void>((r) => jwksServer.listen(0, '127.0.0.1', () => r()));
  const jwksPort = (jwksServer.address() as AddressInfo).port;

  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;
  api = spawn('dotnet', [API_DLL], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      DATABASE_URL: APP_URL,
      AUTH_MODE: 'keycloak',
      KEYCLOAK_ISSUER: ISSUER,
      KEYCLOAK_AUDIENCE: AUDIENCE,
      KEYCLOAK_JWKS_URL: `http://127.0.0.1:${jwksPort}/certs`,
      IMPORT_MODE: 'inline',
      IMPORT_DIR: '/tmp/jatigi-e2e-imports',
      MESSAGING_WORKER: 'off',
      MESSAGING_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
      MESSAGING_QUIET_HOURS: 'off',
      MESSAGING_RATE_PER_SECOND: '100',
      MESSAGING_PUBLIC_URL: 'https://jatigi.test',
      ENABLE_TEST_HOOKS: 'true',
      WEB_DIR: '',
    },
  });
  api.stdout?.on('data', (d) => (apiLog += d));
  api.stderr?.on('data', (d) => (apiLog += d));
  for (let i = 0; i < 100; i++) {
    const ok = await request(BASE).get('/health').then((r) => r.status === 200, () => false);
    if (ok) return;
    if (api.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`L'API n'a pas démarré :\n${apiLog}`);
});

afterAll(async () => {
  api?.kill();
  jwksServer?.close();
  await admin?.end();
});

const upload = async (auth: string, connector: string, dataset: string, file: string, content?: Buffer) =>
  request(BASE)
    .post(`/api/v1/imports/${connector}/${dataset}`)
    .set('Authorization', auth)
    .attach('file', content ?? readFileSync(join(samples, file)), file);

describe('santé et authentification', () => {
  it('GET /health est public', async () => {
    await request(BASE).get('/health').expect(200, { status: 'ok', database: 'ok' });
  });

  it('GET /api/v1 présente le service sans authentification', async () => {
    const res = await request(BASE).get('/api/v1').expect(200);
    expect(res.body).toMatchObject({ service: 'Jatigi API', health: '/health' });
  });

  it('expose le mode de connexion sans secret', async () => {
    const res = await request(BASE).get('/api/v1/auth/config').expect(200);
    expect(res.body).toEqual({ mode: 'keycloak', keycloak: { authority: ISSUER, clientId: 'jatigi-web' } });
  });

  it('refuse une requête sans jeton', async () => {
    await request(BASE).get('/api/v1/customers').expect(401);
  });

  it('refuse un jeton signé par une autre clé', async () => {
    const other = await generateKeyPair('RS256');
    const t = await token('BOA-ML', ['charge-clientele'], { key: other.privateKey });
    await request(BASE).get('/api/v1/customers').set('Authorization', `Bearer ${t}`).expect(401);
  });

  it('refuse un jeton destiné à une autre application', async () => {
    const t = await token('BOA-ML', ['charge-clientele'], { audience: 'autre-api' });
    await request(BASE).get('/api/v1/customers').set('Authorization', `Bearer ${t}`).expect(401);
  });

  it('refuse une institution inconnue', async () => {
    await request(BASE).get('/api/v1/customers').set('Authorization', await as('INCONNUE', 'charge-clientele')).expect(403);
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
    const res = await request(BASE)
      .get('/api/v1/imports')
      .set('Authorization', await as('BOA-ML', 'conformite'))
      .expect(200);
    expect(res.body.length).toBe(4);
    expect(res.body[0].file_name).toBe('faux.csv');
    expect(res.body[0].errors).toBeUndefined();
  });

  it('permet à la conformité de suivre un import', async () => {
    const res = await request(BASE)
      .get(`/api/v1/imports/${customersRunId}`)
      .set('Authorization', await as('BOA-ML', 'conformite'))
      .expect(200);
    expect(res.body.rows_ok).toBe(4);
  });
});

describe('consultation et isolation entre institutions', () => {
  let traoreId: string;

  it('recherche un client par nom', async () => {
    const res = await request(BASE)
      .get('/api/v1/customers?q=traor')
      .set('Authorization', await as('BOA-ML', 'charge-clientele'))
      .expect(200);
    expect(res.body.total).toBe(1);
    traoreId = res.body.items[0].id;
    expect(res.body.items[0]).toMatchObject({ last_name: 'TRAORÉ', first_name: 'Aminata', kyc_status: 'VALID' });
  });

  it('affiche la fiche 360° avec les comptes et trace la consultation', async () => {
    const res = await request(BASE)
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
    const list = await request(BASE).get('/api/v1/customers').set('Authorization', auth).expect(200);
    expect(list.body.total).toBe(0);
    await request(BASE).get(`/api/v1/customers/${traoreId}`).set('Authorization', auth).expect(404);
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

describe('sprint 2 — revues KYC/LBC-FT', () => {
  let traoreId: string;
  const post = async (path: string, role: string, body: object, institution = 'BOA-ML') =>
    request(BASE).post(`/api/v1${path}`).set('Authorization', await as(institution, role)).send(body);
  const get = async (path: string, role: string, institution = 'BOA-ML') =>
    request(BASE).get(`/api/v1${path}`).set('Authorization', await as(institution, role));

  beforeAll(async () => {
    traoreId = (await get('/customers?q=traor', 'charge-clientele')).body.items[0].id;
  });

  it('réserve la revue KYC à la conformité', async () => {
    const res = await post(`/customers/${traoreId}/kyc-reviews`, 'charge-clientele', { decision: 'VALID', riskLevel: 'LOW', pep: false, notes: 'x' });
    expect(res.status).toBe(403);
  });

  it('refuse une revue incomplète en nommant le champ', async () => {
    const res = await post(`/customers/${traoreId}/kyc-reviews`, 'conformite', { decision: 'VALID', riskLevel: 'LOW', pep: false });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/notes/);
  });

  it('enregistre une revue : une PPE est revue au bout de 12 mois même en risque faible', async () => {
    const res = await post(`/customers/${traoreId}/kyc-reviews`, 'conformite', {
      decision: 'VALID', riskLevel: 'LOW', pep: true, notes: 'Pièces vérifiées en agence, conjointe d’un élu local.',
    });
    expect(res.status).toBe(201);
    const expected = new Date();
    expected.setMonth(expected.getMonth() + 12);
    expect(res.body.next_review_on.slice(0, 7)).toBe(expected.toISOString().slice(0, 7));
    const fiche = (await get(`/customers/${traoreId}`, 'charge-clientele')).body;
    expect(fiche).toMatchObject({ kyc_status: 'VALID', risk_level: 'LOW', pep: true });
    expect((await get(`/customers/${traoreId}/kyc-reviews`, 'charge-clientele')).body).toHaveLength(1);
  });

  it('ne laisse plus le SIB écraser un statut KYC revu', async () => {
    const older = readFileSync(join(samples, CLIENTS)).toString('latin1')
      .replace('aminata.traore@exemple.ml;AG01;PART;V', 'aminata.traore@exemple.ml;AG01;PART;E');
    await upload(await as('BOA-ML', 'jatigi-admin'), 'amplitude-exemple', 'customers', 'CLIENTS_20261203.csv', Buffer.from(older, 'latin1'));
    expect((await get(`/customers/${traoreId}`, 'charge-clientele')).body.kyc_status).toBe('VALID');
  });

  it('liste en priorité les dossiers expirés, puis ceux à compléter', async () => {
    const res = await get('/kyc/worklist', 'conformite');
    expect(res.status).toBe(200);
    const refs = res.body.map((r: { external_ref: string }) => r.external_ref);
    expect(refs).not.toContain('0010001'); // revue faite, échéance dans 12 mois
    expect(res.body.map((r: { reason: string }) => r.reason)).toEqual(expect.arrayContaining(['PENDING']));
  });
});

describe('sprint 2 — réclamations', () => {
  let customerId: string;
  let complaintId: string;
  const post = async (path: string, role: string, body: object = {}, institution = 'BOA-ML') =>
    request(BASE).post(`/api/v1${path}`).set('Authorization', await as(institution, role)).send(body);
  const get = async (path: string, role: string, institution = 'BOA-ML') =>
    request(BASE).get(`/api/v1${path}`).set('Authorization', await as(institution, role));

  beforeAll(async () => {
    customerId = (await get('/customers?q=sahel', 'charge-clientele')).body.items[0].id;
  });

  it('enregistre une réclamation avec une référence et des échéances', async () => {
    const res = await post('/complaints', 'charge-clientele', {
      customerId, channel: 'AGENCY', category: 'FEES', subject: 'Frais de tenue de compte prélevés deux fois',
      description: 'Le client constate deux prélèvements de frais sur le relevé de novembre.',
    });
    expect(res.status).toBe(201);
    complaintId = res.body.id;
    expect(res.body.reference).toMatch(/^REC-\d{4}-\d{6}$/);
    expect(res.body).toMatchObject({ status: 'NEW', customer_name: 'Sahel Négoce SARL', ack_overdue: false });
    const ackDays = (+new Date(res.body.ack_due_at) - +new Date(res.body.received_at)) / 864e5;
    expect(Math.round(ackDays)).toBe(2);
    expect(res.body.events.map((e: { kind: string }) => e.kind)).toEqual(['CREATED']);
  });

  it('suit le cycle accusé de réception, note puis résolution', async () => {
    expect((await post(`/complaints/${complaintId}/acknowledge`, 'charge-clientele')).body.status).toBe('ACKNOWLEDGED');
    await post(`/complaints/${complaintId}/notes`, 'charge-clientele', { text: 'Vérification faite avec le back-office.' });
    const closed = await post(`/complaints/${complaintId}/close`, 'charge-clientele', { outcome: 'RESOLVED', resolution: 'Frais en double remboursés le 2 décembre.' });
    expect(closed.body.status).toBe('RESOLVED');
    expect(closed.body.events.map((e: { kind: string }) => e.kind)).toEqual(['CREATED', 'ACKNOWLEDGED', 'NOTE', 'RESOLVED']);
  });

  it('refuse d’accuser réception d’une réclamation déjà close', async () => {
    const res = await post(`/complaints/${complaintId}/acknowledge`, 'charge-clientele');
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/Résolue/);
  });

  it('isole les réclamations entre institutions', async () => {
    expect((await get(`/complaints/${complaintId}`, 'charge-clientele', 'AUTRE-ML')).status).toBe(404);
    expect((await get('/complaints?filter=all', 'charge-clientele', 'AUTRE-ML')).body).toEqual([]);
    expect((await post('/complaints', 'charge-clientele', {
      customerId, channel: 'PHONE', category: 'OTHER', subject: 'x', description: 'y',
    }, 'AUTRE-ML')).status).toBe(400);
  });

  it('exporte la période en CSV lisible par Excel', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const res = await get(`/complaints/export.csv?from=${today}&to=${today}`, 'conformite');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    const lines = res.text.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toMatch(/^Référence;Reçue le;Client/);
    expect(lines[1]).toMatch(/;Sahel Négoce SARL;0010003;Agence;Frais et commissions;.*;Résolue;.*;oui;.*;oui;/);
    expect((await get(`/complaints/export.csv?from=${today}&to=${today}`, 'charge-clientele')).status).toBe(403);
  });
});

describe('sprint 3 — portefeuille et ventes', () => {
  let traoreId: string;
  let coulibalyId: string;
  let oppId: string;
  const call = async (method: 'post' | 'put' | 'patch' | 'get', path: string, role: string, body?: object, institution = 'BOA-ML') => {
    const r = request(BASE)[method](`/api/v1${path}`).set('Authorization', await as(institution, role));
    return body ? r.send(body) : r;
  };

  beforeAll(async () => {
    traoreId = (await call('get', '/customers?q=traor', 'charge-clientele')).body.items[0].id;
    coulibalyId = (await call('get', '/customers?q=coulibaly', 'charge-clientele')).body.items[0].id;
  });

  it('réserve l’affectation du portefeuille à l’administrateur', async () => {
    expect((await call('put', `/customers/${traoreId}/assignee`, 'charge-clientele', { assignee: 'user-charge-clientele' })).status).toBe(403);
    const res = await call('put', `/customers/${traoreId}/assignee`, 'jatigi-admin', { assignee: 'user-charge-clientele' });
    expect(res.body).toEqual({ id: traoreId, assigned_to: 'user-charge-clientele' });
  });

  it('limite « mes clients » au portefeuille du chargé', async () => {
    const res = await call('get', '/customers?mine=1', 'charge-clientele');
    expect(res.body.items.map((c: { id: string }) => c.id)).toEqual([traoreId]);
  });

  it('enregistre un contact et met la prochaine action dans l’agenda', async () => {
    const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    const bad = await call('post', `/customers/${coulibalyId}/interactions`, 'charge-clientele', { kind: 'CALL', summary: 'x', nextAction: 'Rappeler' });
    expect(bad.status).toBe(400);
    const res = await call('post', `/customers/${coulibalyId}/interactions`, 'charge-clientele', {
      kind: 'VISIT', summary: 'Visite à la boutique de Médina-Coura : besoin de trésorerie avant la Tabaski.',
      nextAction: 'Envoyer la simulation de crédit', nextActionOn: yesterday,
    });
    expect(res.status).toBe(201);
    const agenda = (await call('get', '/agenda', 'charge-clientele')).body;
    expect(agenda).toHaveLength(1);
    expect(agenda[0]).toMatchObject({ customer_name: 'Moussa COULIBALY', next_action: 'Envoyer la simulation de crédit', overdue: true });
    expect((await call('post', `/interactions/${agenda[0].id}/done`, 'charge-clientele')).status).toBe(201);
    expect((await call('get', '/agenda', 'charge-clientele')).body).toHaveLength(0);
    expect((await call('get', `/customers/${coulibalyId}/interactions`, 'conformite')).body).toHaveLength(1);
  });

  it('suit une opportunité jusqu’à la signature, puis la fige', async () => {
    const created = await call('post', '/opportunities', 'charge-clientele', {
      customerId: coulibalyId, product: 'LOAN', title: 'Crédit de campagne Tabaski', amount: 5000000, expectedCloseOn: '2027-05-15',
    });
    expect(created.status).toBe(201);
    oppId = created.body.id;
    expect(created.body).toMatchObject({ stage: 'LEAD', amount: '5000000.00', owner: 'user-charge-clientele', customer_name: 'Moussa COULIBALY' });
    expect((await call('patch', `/opportunities/${oppId}`, 'charge-clientele', { stage: 'LOST' })).status).toBe(400);
    expect((await call('patch', `/opportunities/${oppId}`, 'charge-clientele', { stage: 'PROPOSAL', amount: 4500000 })).body)
      .toMatchObject({ stage: 'PROPOSAL', amount: '4500000.00' });
    const won = await call('patch', `/opportunities/${oppId}`, 'charge-clientele', { stage: 'WON' });
    expect(won.body.closed_at).not.toBeNull();
    expect((await call('patch', `/opportunities/${oppId}`, 'charge-clientele', { stage: 'LEAD' })).status).toBe(409);
  });

  it('résume le pipeline et isole les opportunités entre institutions', async () => {
    const summary = (await call('get', '/opportunities/summary?mine=1', 'charge-clientele')).body;
    expect(summary).toEqual([{ stage: 'WON', count: 1, amount: '4500000.00' }]);
    expect((await call('get', '/opportunities', 'charge-clientele', undefined, 'AUTRE-ML')).body).toEqual([]);
    expect((await call('patch', `/opportunities/${oppId}`, 'charge-clientele', { amount: 1 }, 'AUTRE-ML')).status).toBe(404);
  });
});

describe('sprint 4 — parcours crédit', () => {
  let customerId: string;
  let loanId: string;
  const call = async (method: 'post' | 'get', path: string, role: string, body?: object, institution = 'BOA-ML', user?: string) => {
    const t = await new SignJWT({ institution, preferred_username: user ?? `user-${role}`, realm_access: { roles: [role] } })
      .setProtectedHeader({ alg: 'RS256', kid: KID }).setSubject('u').setIssuer(ISSUER).setAudience(AUDIENCE).setExpirationTime('5m').sign(privateKey);
    const r = request(BASE)[method](`/api/v1${path}`).set('Authorization', `Bearer ${t}`);
    return body ? r.send(body) : r;
  };

  beforeAll(async () => {
    customerId = (await call('get', '/customers?q=traor', 'charge-clientele')).body.items[0].id;
  });

  it('crée une demande avec la liste des pièces du produit et le taux d’endettement', async () => {
    const res = await call('post', '/loan-applications', 'charge-clientele', {
      customerId, product: 'CONSUMER', amount: 1200000, durationMonths: 12, annualRatePct: 12,
      purpose: 'Équipement de la maison', monthlyIncome: 400000, existingMonthlyDebt: 20000,
    });
    expect(res.status).toBe(201);
    loanId = res.body.id;
    expect(res.body.reference).toMatch(/^CRD-\d{4}-\d{6}$/);
    expect(res.body.documents.map((d: { kind: string }) => d.kind).sort()).toEqual(['EMPLOYER', 'ID', 'INCOME', 'INSURANCE']);
    expect(res.body.analysis.installment).toBeCloseTo(106618.55, 1);
    expect(res.body.analysis.ratio).toBeCloseTo(0.3165, 3);
  });

  it('refuse la transmission sans consentement BIC puis sans les pièces obligatoires', async () => {
    let res = await call('post', `/loan-applications/${loanId}/submit`, 'charge-clientele');
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/consentement/);
    await call('post', `/loan-applications/${loanId}/bic-consent`, 'charge-clientele');
    await call('post', `/loan-applications/${loanId}/documents/ID/received`, 'charge-clientele');
    res = await call('post', `/loan-applications/${loanId}/submit`, 'charge-clientele');
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/Pièces manquantes/);
    expect(res.body.message).not.toMatch(/décès/); // l'assurance est facultative pour ce produit
    await call('post', `/loan-applications/${loanId}/documents/INCOME/received`, 'charge-clientele');
    await call('post', `/loan-applications/${loanId}/documents/EMPLOYER/received`, 'charge-clientele');
    res = await call('post', `/loan-applications/${loanId}/submit`, 'charge-clientele');
    expect(res.body.status).toBe('SUBMITTED');
  });

  it('applique la règle des quatre yeux à la décision', async () => {
    expect((await call('post', `/loan-applications/${loanId}/decision`, 'charge-clientele', { decision: 'APPROVED', note: 'x' })).status).toBe(403);
    await call('post', `/loan-applications/${loanId}/review`, 'analyste-credit');
    // Un analyste qui aurait monté le dossier ne peut pas le décider.
    const self = await call('post', `/loan-applications/${loanId}/decision`, 'analyste-credit', { decision: 'APPROVED', note: 'ok' }, 'BOA-ML', 'user-charge-clientele');
    expect(self.status).toBe(403);
    const ok = await call('post', `/loan-applications/${loanId}/decision`, 'analyste-credit', { decision: 'APPROVED', note: 'Endettement 32 %, revenus stables.' });
    expect(ok.body).toMatchObject({ status: 'APPROVED', decided_by: 'user-analyste-credit' });
    expect(ok.body.events.map((e: { kind: string }) => e.kind)).toEqual([
      'CREATED', 'BIC_CONSENT', 'DOCUMENT', 'DOCUMENT', 'DOCUMENT', 'SUBMITTED', 'IN_REVIEW', 'APPROVED',
    ]);
  });

  it('exporte une seule fois les crédits accordés vers le SIB', async () => {
    const first = await call('post', '/loan-applications/sib-export', 'jatigi-admin');
    expect(first.status).toBe(200);
    expect(first.headers['x-jatigi-count']).toBe('1');
    expect(first.text).toMatch(/^REFERENCE;CLI_NUM;PRODUIT/);
    expect(first.text).toMatch(/;0010001;CONSUMER;1200000\.00;XOF;12;12\.00;/);
    const second = await call('post', '/loan-applications/sib-export', 'jatigi-admin');
    expect(second.headers['x-jatigi-count']).toBe('0');
    expect((await call('get', `/loan-applications/${loanId}`, 'conformite')).body.status).toBe('SENT_TO_SIB');
  });

  it('isole les demandes entre institutions', async () => {
    expect((await call('get', `/loan-applications/${loanId}`, 'analyste-credit', undefined, 'AUTRE-ML')).status).toBe(404);
    expect((await call('get', '/loan-applications?filter=all', 'analyste-credit', undefined, 'AUTRE-ML')).body).toEqual([]);
  });
});

describe('sprint 5 — recouvrement amiable', () => {
  const IMPAYES = 'amplitude-exemple_IMPAYES_20261201.csv';
  const call = async (method: 'post' | 'get', path: string, role: string, body?: object, institution = 'BOA-ML') => {
    const r = request(BASE)[method](`/api/v1${path}`).set('Authorization', await as(institution, role));
    return body ? r.send(body) : r;
  };
  let sahelArrear: string;

  it('importe les impayés du SIB et les classe par tranche de retard', async () => {
    const res = await upload(await as('BOA-ML', 'jatigi-admin'), 'amplitude-exemple', 'arrears', IMPAYES);
    expect(res.body.run).toMatchObject({ status: 'DONE', rows_ok: 3 });
    const summary = (await call('get', '/collections/summary', 'charge-clientele')).body;
    const byBucket = Object.fromEntries(summary.map((s: { bucket: string; count: number; amount: string }) => [s.bucket, s]));
    expect(byBucket['90+']).toMatchObject({ count: 1, amount: '1250000.00' });
    expect(byBucket['31-60'].count).toBe(1);
    const list = (await call('get', '/collections?bucket=90%2B', 'charge-clientele')).body;
    expect(list[0]).toMatchObject({ customer_name: 'Sahel Négoce SARL', days_past_due: 95, account_ref: '25100010003' });
    sahelArrear = list[0].id;
  });

  it('enregistre une promesse de paiement et signale si elle n’est pas tenue', async () => {
    expect((await call('post', `/collections/${sahelArrear}/actions`, 'charge-clientele', { kind: 'PROMISE', promiseAmount: 500000 })).status).toBe(400);
    const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    const res = await call('post', `/collections/${sahelArrear}/actions`, 'charge-clientele', {
      kind: 'PROMISE', text: 'Le gérant s’engage par téléphone.', promiseAmount: 500000, promiseDate: yesterday,
    });
    expect(res.body).toMatchObject({ status: 'PROMISE', promise_broken: true });
    expect((await call('get', '/collections?filter=broken', 'charge-clientele')).body.map((a: { id: string }) => a.id)).toEqual([sahelArrear]);
  });

  it('régularise un impayé absent du fichier suivant, sans toucher aux autres', async () => {
    const next = 'CPT_NUM;MONTANT_IMPAYE;CPT_DEVISE;NB_JOURS_RETARD\r\n25100010003;1 250 000,00;XOF;96\r\n25100010001;12 500,00;XOF;9\r\n';
    await upload(await as('BOA-ML', 'jatigi-admin'), 'amplitude-exemple', 'arrears', 'IMPAYES_20261202.csv', Buffer.from(next, 'latin1'));
    const settled = (await call('get', '/collections?filter=settled', 'charge-clientele')).body;
    expect(settled.map((a: { account_ref: string }) => a.account_ref)).toEqual(['25100010002']);
    expect((await call('get', `/collections/${sahelArrear}`, 'charge-clientele')).body).toMatchObject({ days_past_due: 96, status: 'PROMISE' });
  });

  it('transmet au contentieux et sort le dossier de l’amiable', async () => {
    const res = await call('post', `/collections/${sahelArrear}/escalate`, 'charge-clientele', { reason: 'Promesse non tenue, plus de 90 jours.' });
    expect(res.body.status).toBe('ESCALATED');
    expect((await call('post', `/collections/${sahelArrear}/actions`, 'charge-clientele', { kind: 'CALL', text: 'x' })).status).toBe(409);
    expect((await call('get', `/collections/${sahelArrear}`, 'charge-clientele', undefined, 'AUTRE-ML')).status).toBe(404);
  });
});

describe('sprint 5 — campagnes', () => {
  const call = async (method: 'post' | 'get' | 'put', path: string, role: string, body?: object) => {
    const r = request(BASE)[method](`/api/v1${path}`).set('Authorization', await as('BOA-ML', role));
    return body ? r.send(body) : r;
  };
  let campaignId: string;

  it('ne cible que les clients qui ont donné leur consentement', async () => {
    const before = (await call('post', '/campaigns/preview', 'jatigi-admin', { channel: 'SMS', filters: { segments: ['part', 'prem'] } })).body;
    expect(before).toEqual({ reached: 0, excludedNoConsent: 2 });
    const traoreId = (await call('get', '/customers?q=traor', 'charge-clientele')).body.items[0].id;
    const consent = await call('put', `/customers/${traoreId}/marketing-consent`, 'charge-clientele', { optIn: true });
    expect(consent.body).toMatchObject({ marketing_opt_in: true, marketing_opt_in_by: 'user-charge-clientele' });
    const after = (await call('post', '/campaigns/preview', 'jatigi-admin', { channel: 'SMS', filters: { segments: ['PART', 'PREM'] } })).body;
    expect(after).toEqual({ reached: 1, excludedNoConsent: 1 });
  });

  it('refuse un SMS trop long et réserve les campagnes à l’administrateur', async () => {
    expect((await call('post', '/campaigns', 'jatigi-admin', { name: 'x', channel: 'SMS', message: 'a'.repeat(460) })).status).toBe(400);
    expect((await call('post', '/campaigns', 'charge-clientele', { name: 'x', channel: 'SMS', message: 'y' })).status).toBe(403);
  });

  it('fige les destinataires au lancement et exporte les messages personnalisés', async () => {
    const created = await call('post', '/campaigns', 'jatigi-admin', {
      name: 'Épargne Tabaski', channel: 'SMS', message: 'Bonjour {prenom}, ouvrez votre plan épargne Tabaski en agence.',
      filters: { segments: ['PART', 'PREM'] },
    });
    campaignId = created.body.id;
    expect((await call('get', `/campaigns/${campaignId}/recipients.csv`, 'jatigi-admin')).status).toBe(409);
    const launched = await call('post', `/campaigns/${campaignId}/launch`, 'jatigi-admin');
    expect(launched.body).toMatchObject({ status: 'READY', recipients_count: 1 });
    expect((await call('post', `/campaigns/${campaignId}/launch`, 'jatigi-admin')).status).toBe(409);
    const csv = (await call('get', `/campaigns/${campaignId}/recipients.csv`, 'jatigi-admin')).text.replace(/^﻿/, '');
    expect(csv).toBe('destinataire;message\r\n+22376123456;Bonjour Aminata, ouvrez votre plan épargne Tabaski en agence.\r\n');
  });
});

describe('sprint 6 — assurance et bancassurance', () => {
  const call = async (method: 'post' | 'get', path: string, role: string, body?: object, institution = 'BOA-ML') => {
    const r = request(BASE)[method](`/api/v1${path}`).set('Authorization', await as(institution, role));
    return body ? r.send(body) : r;
  };
  const today = new Date().toISOString().slice(0, 10);
  const inDays = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  let bankId: string;
  let agentId: string;
  let policyId: string;
  let claimId: string;

  it('crée les intermédiaires et refuse un code en double', async () => {
    bankId = (await call('post', '/intermediaries', 'jatigi-admin', { code: 'boa-guichet', name: 'Guichets BOA-Mali', kind: 'BANK', commissionRatePct: 10 })).body.id;
    agentId = (await call('post', '/intermediaries', 'jatigi-admin', { code: 'AG-KAYES', name: 'Agence générale de Kayes', kind: 'GENERAL_AGENT', commissionRatePct: 15 })).body.id;
    expect((await call('post', '/intermediaries', 'jatigi-admin', { code: 'BOA-GUICHET', name: 'x', kind: 'BANK' })).status).toBe(409);
    expect((await call('post', '/intermediaries', 'charge-clientele', { code: 'X', name: 'x', kind: 'BANK' })).status).toBe(403);
  });

  it('souscrit une police et la classe dans les renouvellements à moins de 60 jours', async () => {
    const coulibalyId = (await call('get', '/customers?q=coulibaly', 'charge-clientele')).body.items[0].id;
    const res = await call('post', '/policies', 'charge-clientele', {
      customerId: coulibalyId, product: 'AUTO', intermediaryId: agentId, startDate: inDays(-300), endDate: inDays(45),
      premiumAmount: 30000, premiumFrequency: 'MONTHLY', insuredAmount: 8000000,
    });
    expect(res.status).toBe(201);
    policyId = res.body.id;
    expect(res.body.policy_number).toMatch(/^POL-\d{4}-\d{6}$/);
    const renewals = (await call('get', '/policies?filter=renewals', 'charge-clientele')).body;
    expect(renewals.map((x: { id: string }) => x.id)).toEqual([policyId]);
    const inter = (await call('get', '/intermediaries', 'charge-clientele')).body.find((i: { id: string }) => i.id === agentId);
    expect(inter).toMatchObject({ policies: 1, annual_premiums: '360000.00', estimated_commission: '54000.00' });
  });

  it('renouvelle la police et la sort des renouvellements', async () => {
    expect((await call('post', `/policies/${policyId}/renew`, 'charge-clientele', { endDate: inDays(10) })).status).toBe(400);
    const res = await call('post', `/policies/${policyId}/renew`, 'charge-clientele', { endDate: inDays(410) });
    expect(res.body.end_date).toBe(inDays(410));
    expect((await call('get', '/policies?filter=renewals', 'charge-clientele')).body).toEqual([]);
  });

  it('refuse un sinistre hors période et suit un sinistre jusqu’au règlement', async () => {
    expect((await call('post', '/claims', 'charge-clientele', { policyId, occurredOn: inDays(-400), description: 'x' })).status).toBe(409);
    const declared = await call('post', '/claims', 'charge-clientele', { policyId, occurredOn: today, description: 'Accrochage au rond-point de l’Indépendance.', estimatedAmount: 450000 });
    expect(declared.status).toBe(201);
    claimId = declared.body.id;
    expect(declared.body.reference).toMatch(/^SIN-\d{4}-\d{6}$/);
    expect((await call('post', `/claims/${claimId}/decision`, 'charge-clientele', { decision: 'ACCEPTED', note: 'x' })).status).toBe(403);
    expect((await call('post', `/claims/${claimId}/settle`, 'gestionnaire-sinistres', { amount: 1 })).status).toBe(409);
    await call('post', `/claims/${claimId}/review`, 'gestionnaire-sinistres');
    await call('post', `/claims/${claimId}/decision`, 'gestionnaire-sinistres', { decision: 'ACCEPTED', note: 'Responsabilité du tiers établie, constat amiable reçu.' });
    const settled = await call('post', `/claims/${claimId}/settle`, 'gestionnaire-sinistres', { amount: 420000 });
    expect(settled.body).toMatchObject({ status: 'SETTLED', settled_amount: '420000.00' });
    expect(settled.body.events.map((e: { kind: string }) => e.kind)).toEqual(['DECLARED', 'UNDER_REVIEW', 'ACCEPTED', 'SETTLED']);
  });

  it('propose l’assurance emprunteur sur un crédit accordé, une seule fois', async () => {
    const opps = (await call('get', '/bancassurance/opportunities', 'charge-clientele')).body;
    expect(opps).toHaveLength(1);
    const loanId = opps[0].id;
    const res = await call('post', `/loan-applications/${loanId}/insurance`, 'charge-clientele', { intermediaryId: bankId, premiumAmount: 1500, premiumFrequency: 'MONTHLY' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ product: 'LOAN_INSURANCE', insured_amount: '1200000.00', intermediary_kind: 'BANK', loan_application_id: loanId });
    expect((await call('post', `/loan-applications/${loanId}/insurance`, 'charge-clientele', { premiumAmount: 1500, premiumFrequency: 'MONTHLY' })).status).toBe(409);
    expect((await call('get', '/bancassurance/opportunities', 'charge-clientele')).body).toEqual([]);
  });

  it('isole polices et sinistres entre institutions', async () => {
    expect((await call('get', `/policies/${policyId}`, 'charge-clientele', undefined, 'AUTRE-ML')).status).toBe(404);
    expect((await call('get', `/claims/${claimId}`, 'gestionnaire-sinistres', undefined, 'AUTRE-ML')).status).toBe(404);
    expect((await call('get', '/intermediaries', 'charge-clientele', undefined, 'AUTRE-ML')).body).toEqual([]);
  });
});

describe('sprint 7 — tableau de pilotage', () => {
  const get = async (path: string, role: string, institution = 'BOA-ML') =>
    request(BASE).get(`/api/v1${path}`).set('Authorization', await as(institution, role));

  it('réserve le tableau de pilotage à la direction (admin, conformité)', async () => {
    expect((await get('/dashboard', 'charge-clientele')).status).toBe(403);
    expect((await get('/dashboard', 'conformite')).status).toBe(200);
  });

  it('agrège chaque domaine et compare les agences', async () => {
    const d = (await get('/dashboard', 'jatigi-admin')).body;
    const total = (await dbAs('BOA-ML', 'SELECT count(*)::int AS n FROM customers'))[0].n;
    expect(d.customers.total).toBe(total);
    expect(d.branches.reduce((s: number, b: { customers: number }) => s + b.customers, 0)).toBe(total);
    expect(d.insurance.active).toBeGreaterThanOrEqual(2);
    expect(d.insurance.uninsured_loans).toBe(0);
    // 30 000 par mois (360 000) + 1 500 par mois (18 000) ; 420 000 réglés dans l'année.
    expect(d.insurance).toMatchObject({ annual_premiums: '378000.00', settled_year: '420000.00', loss_ratio: 111.1 });
    expect(d.collections.amount).toBe(d.collections.buckets.reduce((s: number, b: { amount: string }) => s + Number(b.amount), 0).toFixed(2));
    expect(d.collections.buckets.map((b: { bucket: string }) => b.bucket)).toEqual(['1-30', '31-60', '61-90', '90+']);
  });

  it('filtre par agence sans mélanger les chiffres', async () => {
    const all = (await get('/dashboard', 'jatigi-admin')).body;
    const codes: string[] = (await get('/dashboard/branches', 'jatigi-admin')).body;
    expect(codes.length).toBe(all.branches.length);
    const first = all.branches[0];
    const one = (await get(`/dashboard?branch=${encodeURIComponent(first.branch)}`, 'jatigi-admin')).body;
    expect(one.customers.total).toBe(first.customers);
    expect(one.customers.deposits).toBe(first.deposits);
    expect(one.branches).toEqual([]);
  });

  it('ne montre rien d’une autre institution', async () => {
    const d = (await get('/dashboard', 'jatigi-admin', 'AUTRE-ML')).body;
    expect(d.insurance.active).toBe(0);
    expect(d.insurance.settled_year).toBe('0');
  });
});

describe('sprint 8 — envoi direct des campagnes', () => {
  const call = async (method: 'post' | 'get' | 'put', path: string, role: string, body?: object) => {
    const r = request(BASE)[method](`/api/v1${path}`).set('Authorization', await as('BOA-ML', role));
    return body ? r.send(body) : r;
  };
  const hook = (code: string, kind: 'status' | 'inbound', body: object, token: string | null = WEBHOOK_TOKEN) =>
    request(BASE).post(`/api/v1/messaging/${code}/${kind}${token ? `?token=${token}` : ''}`).send(body);
  let campaignId: string;
  let ids: Record<string, string>;
  let total: number;

  it('décrit la passerelle et les adresses de rappel à déclarer', async () => {
    const info = (await call('get', '/messaging', 'jatigi-admin')).body;
    expect(info).toMatchObject({ provider: 'simulation', simulated: true, channels: ['SMS', 'WHATSAPP'], quietHours: null });
    expect(info.webhooks.status).toBe(`https://jatigi.test/api/v1/messaging/BOA-ML/status?token=${WEBHOOK_TOKEN}`);
    expect((await call('get', '/messaging', 'charge-clientele')).status).toBe(403);
  });

  it('met en file les destinataires figés, une seule fois', async () => {
    const customers = (await call('get', '/customers?pageSize=50', 'charge-clientele')).body.items as { id: string; phone: string | null; last_name: string | null }[];
    const withPhone = customers.filter((c) => c.phone);
    for (const c of withPhone) await call('put', `/customers/${c.id}/marketing-consent`, 'charge-clientele', { optIn: true });
    ids = Object.fromEntries(withPhone.map((c) => [c.phone as string, c.id]));
    // Un numéro que la simulation refuse (finit par 99).
    const refused = withPhone.find((c) => c.phone !== '+22376123456')!;
    await dbAs('BOA-ML', `UPDATE customers SET phone = '+22370000099' WHERE id = $1`, [refused.id]);
    delete ids[refused.phone as string];
    ids['+22370000099'] = refused.id;
    const created = await call('post', '/campaigns', 'jatigi-admin', { name: 'Relance carte', channel: 'SMS', message: 'Bonjour {prenom}, votre carte vous attend. STOP au 36 000' });
    campaignId = created.body.id;
    expect((await call('post', `/campaigns/${campaignId}/send`, 'jatigi-admin')).status).toBe(409);
    const n = (await call('post', `/campaigns/${campaignId}/launch`, 'jatigi-admin')).body.recipients_count;
    expect(n).toBe(withPhone.length);
    total = n;
    expect((await call('post', `/campaigns/${campaignId}/send`, 'charge-clientele')).status).toBe(403);
    expect((await call('post', `/campaigns/${campaignId}/send`, 'jatigi-admin')).body).toEqual({ queued: n });
    expect((await call('post', `/campaigns/${campaignId}/send`, 'jatigi-admin')).status).toBe(409);
  });

  it('envoie, saute les consentements retirés entre-temps et note les refus', async () => {
    const third = Object.entries(ids).find(([phone]) => phone !== '+22376123456' && phone !== '+22370000099');
    if (third) await call('put', `/customers/${third[1]}/marketing-consent`, 'charge-clientele', { optIn: false });
    await tick();
    const c = (await call('get', `/campaigns/${campaignId}`, 'jatigi-admin')).body;
    expect(c.counts.FAILED).toBe(1);
    expect(c.counts.SENT).toBe(total - 1 - (third ? 1 : 0));
    expect(c.send_status).toBe('DONE');
    expect(c.failures.map((f: { error: string }) => f.error)).toEqual(expect.arrayContaining(['Numéro inconnu du réseau (simulation)']));
    if (third) expect(c.counts.SKIPPED).toBe(1);
  });

  it('applique les accusés de réception authentifiés, sans recul ni fuite entre institutions', async () => {
    const [{ provider_message_id: pid }] = await dbAs('BOA-ML',
      `SELECT provider_message_id FROM campaign_recipients WHERE campaign_id = $1 AND status = 'SENT' AND address = '+22376123456'`, [campaignId]);
    const sentBefore = (await call('get', `/campaigns/${campaignId}`, 'jatigi-admin')).body.counts.SENT;
    expect((await hook('BOA-ML', 'status', { id: pid, status: 'DELIVERED' }, null)).status).toBe(403);
    expect((await hook('BOA-ML', 'status', { id: pid, status: 'DELIVERED' }, 'mauvais-jeton-mauvais-jeton-xx')).status).toBe(403);
    expect((await hook('AUTRE-ML', 'status', { id: pid, status: 'FAILED' })).status).toBe(200);
    expect((await hook('BOA-ML', 'status', { id: pid, status: 'DELIVERED' })).status).toBe(200);
    await hook('BOA-ML', 'status', { id: pid, status: 'SENT' });
    const c = (await call('get', `/campaigns/${campaignId}`, 'jatigi-admin')).body;
    expect(c.counts.DELIVERED).toBe(1);
    expect(c.counts.SENT ?? 0).toBe(sentBefore - 1);
  });

  it('désinscrit le client qui répond ARRÊT et le trace', async () => {
    const res = await hook('BOA-ML', 'inbound', { from: '+22376123456', text: ' Arrêt ' });
    expect(res.status).toBe(200);
    await hook('BOA-ML', 'inbound', { from: '+22376123456', text: 'Merci !' });
    const [cust] = await dbAs('BOA-ML', `SELECT marketing_opt_in, marketing_opt_in_by FROM customers WHERE phone = '+22376123456'`);
    expect(cust.marketing_opt_in).toBe(false);
    expect(cust.marketing_opt_in_by).toMatch(/^réponse Arrêt/);
    const inbound = await dbAs('BOA-ML', 'SELECT action, customers FROM inbound_messages ORDER BY id');
    expect(inbound).toEqual([{ action: 'OPT_OUT', customers: 1 }, { action: 'IGNORED', customers: 0 }]);
    const audit = await dbAs('BOA-ML', `SELECT actor FROM audit_log WHERE action = 'CONSENT_WITHDRAWN' AND actor LIKE 'sms:%'`);
    expect(audit).toEqual([{ actor: 'sms:+22376123456' }]);
  });

  it('arrête un envoi en cours', async () => {
    await call('put', `/customers/${ids['+22376123456']}/marketing-consent`, 'charge-clientele', { optIn: true });
    const created = await call('post', '/campaigns', 'jatigi-admin', { name: 'Arrêt test', channel: 'WHATSAPP', message: 'Bonjour {prenom}' });
    await call('post', `/campaigns/${created.body.id}/launch`, 'jatigi-admin');
    await call('post', `/campaigns/${created.body.id}/send`, 'jatigi-admin');
    expect((await call('post', `/campaigns/${created.body.id}/cancel-sending`, 'jatigi-admin')).body.skipped).toBeGreaterThan(0);
    await tick();
    const c = (await call('get', `/campaigns/${created.body.id}`, 'jatigi-admin')).body;
    expect(c.send_status).toBe('CANCELLED');
    expect(c.counts.SENT ?? 0).toBe(0);
  });
});
