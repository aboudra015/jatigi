/**
 * Applique les migrations SQL de ./migrations dans l'ordre, une seule fois chacune.
 * À lancer avec le rôle propriétaire du schéma (DATABASE_ADMIN_URL), jamais avec le rôle applicatif.
 * Accorde ensuite au rôle applicatif (APP_DB_ROLE, par défaut jatigi_app) les seuls droits dont l'API a besoin.
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';

const APP_GRANTS = `
  GRANT USAGE ON SCHEMA public TO %ROLE%;
  GRANT SELECT ON institutions TO %ROLE%;
  GRANT SELECT, INSERT, UPDATE ON customers, accounts, import_runs TO %ROLE%;
  GRANT SELECT, INSERT ON audit_log TO %ROLE%;
  GRANT SELECT, INSERT ON kyc_reviews, complaint_events TO %ROLE%;
  GRANT SELECT, INSERT, UPDATE ON complaints TO %ROLE%;
  GRANT SELECT ON institution_settings TO %ROLE%;
  GRANT SELECT, INSERT, UPDATE ON interactions, opportunities TO %ROLE%;
  GRANT SELECT, INSERT, UPDATE ON loan_applications, loan_documents TO %ROLE%;
  GRANT SELECT, INSERT ON loan_events TO %ROLE%;
  GRANT SELECT, INSERT, UPDATE ON arrears, campaigns TO %ROLE%;
  GRANT SELECT, INSERT ON collection_actions TO %ROLE%;
  GRANT SELECT, INSERT, UPDATE ON campaign_recipients TO %ROLE%;
  GRANT SELECT, INSERT ON inbound_messages TO %ROLE%;
  GRANT SELECT, INSERT, UPDATE ON intermediaries, policies, claims TO %ROLE%;
  GRANT SELECT, INSERT ON claim_events TO %ROLE%;
  GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO %ROLE%;
`;

export async function migrate(adminUrl: string, appRole: string, log = console.log, seedDemo = false): Promise<string[]> {
  if (!/^[a-z_][a-z0-9_]*$/.test(appRole)) throw new Error(`Nom de rôle invalide : ${appRole}`);
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const dir = join(__dirname, '..', '..', 'migrations');
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = readFileSync(join(dir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`Échec de la migration ${file} : ${(e as Error).message}`);
      }
      applied.push(file);
      log(`Migration appliquée : ${file}`);
    }
    if (seedDemo) {
      // Données fictives de démonstration, rejouables sans doublon (ON CONFLICT DO NOTHING).
      await client.query(readFileSync(join(__dirname, '..', '..', 'seeds', 'demo.sql'), 'utf8'));
      log('Données de démonstration chargées.');
    }
    const role = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [appRole]);
    if (role.rowCount) {
      await client.query(APP_GRANTS.replace(/%ROLE%/g, appRole));
      log(`Droits accordés au rôle applicatif : ${appRole}`);
    } else {
      log(`Attention : le rôle applicatif ${appRole} n'existe pas, aucun droit accordé.`);
    }
    return applied;
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) {
    console.error('DATABASE_ADMIN_URL est obligatoire.');
    process.exit(1);
  }
  migrate(url, process.env.APP_DB_ROLE ?? 'jatigi_app', console.log, process.env.SEED_DEMO === 'true').catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
