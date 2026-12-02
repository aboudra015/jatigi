/**
 * Import d'un fichier d'arrêté en ligne de commande (palier Essentiel : tâche planifiée après le dépôt SFTP).
 *
 *   npm run import -- --institution BOA-ML --connector amplitude-exemple --dataset customers --file CLIENTS_20261201.csv
 *
 * Le traitement est fait immédiatement (mode inline), sans passer par Redis.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { readFile } from 'fs/promises';
import { basename } from 'path';
import { WorkerModule } from '../src/app.module';
import { loadConfig } from '../src/config';
import { ImportsService } from '../src/imports/imports.service';
import { InstitutionsService } from '../src/institutions/institutions.service';

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  if (!v) {
    console.error(`Argument manquant : --${name}`);
    process.exit(2);
  }
  return v;
}

async function main() {
  const [code, connector, dataset, file] = ['institution', 'connector', 'dataset', 'file'].map(arg);
  // L'outil n'authentifie personne (accès réservé à l'exploitation) : la configuration d'auth n'est pas utilisée.
  const config = loadConfig({ KEYCLOAK_ISSUER: 'http://non-utilise', ...process.env, AUTH_MODE: 'keycloak', IMPORT_MODE: 'inline' });
  const app = await NestFactory.createApplicationContext(WorkerModule.register(config), { logger: ['error', 'warn', 'log'] });
  try {
    const institution = await app.get(InstitutionsService).findByCode(code);
    if (!institution) throw new Error(`Institution inconnue : ${code}`);
    const principal = { userId: 'cli', username: 'import-cli', institutionId: institution.id, institutionCode: code, roles: [] };
    const result = await app
      .get(ImportsService)
      .submit(principal, connector, dataset, { originalname: basename(file), buffer: await readFile(file) });
    const r = result.run;
    console.log(result.duplicate ? `Fichier déjà importé (import ${r.id}, statut ${r.status}).` : `Import ${r.id} : ${r.status}, ${r.rows_ok}/${r.rows_total} lignes, ${r.rows_error} erreur(s).`);
    for (const e of r.errors.slice(0, 20)) console.log(`  ligne ${e.line} : ${e.message}`);
    process.exitCode = r.status === 'FAILED' ? 1 : 0;
  } finally {
    await app.close();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
