import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { Principal } from '../auth/auth.types';
import { APP_CONFIG, AppConfig } from '../config';
import { DbService } from '../db/db.service';
import { CONNECTORS, findConnector } from './connectors';
import { FileImporter, ImportRun, RUN_COLUMNS } from './file-importer.service';
import { ImportQueue } from './import-queue';
import { Dataset, DATASETS } from './mapping';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface UploadedSibFile {
  originalname: string;
  buffer: Buffer;
}

@Injectable()
export class ImportsService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: DbService,
    private readonly queue: ImportQueue,
    private readonly importer: FileImporter,
  ) {}

  listConnectors() {
    return CONNECTORS.map((c) => ({ id: c.id, label: c.label, datasets: Object.keys(c.datasets) }));
  }

  /**
   * Enregistre le fichier et lance son traitement.
   * Un fichier déjà importé (même empreinte SHA-256) n'est pas retraité : l'import existant est renvoyé.
   */
  async submit(principal: Principal, connectorId: string, dataset: string, file?: UploadedSibFile) {
    const connector = findConnector(connectorId);
    if (!connector) throw new NotFoundException(`Connecteur inconnu : ${connectorId}`);
    if (!DATASETS.includes(dataset as Dataset) || !connector.datasets[dataset as Dataset]) {
      throw new BadRequestException(`Jeu de données non pris en charge par ${connectorId} : ${dataset}`);
    }
    if (!file?.buffer?.length) throw new BadRequestException('Fichier manquant ou vide (champ « file »).');

    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const { run, duplicate } = await this.db.withInstitution(principal.institutionId, async (c) => {
      const inserted = (
        await c.query(
          `INSERT INTO import_runs (institution_id, connector, dataset, file_name, file_sha256, status, requested_by)
           VALUES ($1, $2, $3, $4, $5, 'QUEUED', $6)
           ON CONFLICT (institution_id, connector, dataset, file_sha256) DO NOTHING
           RETURNING ${RUN_COLUMNS}`,
          [principal.institutionId, connectorId, dataset, file.originalname, sha256, principal.username],
        )
      ).rows[0] as ImportRun | undefined;
      if (inserted) return { run: inserted, duplicate: false };
      const existing = (
        await c.query(
          `SELECT ${RUN_COLUMNS} FROM import_runs WHERE connector = $1 AND dataset = $2 AND file_sha256 = $3`,
          [connectorId, dataset, sha256],
        )
      ).rows[0] as ImportRun;
      return { run: existing, duplicate: true };
    });
    if (duplicate) return { duplicate, run };

    const dir = join(this.config.importDir, principal.institutionId);
    await mkdir(dir, { recursive: true });
    const filePath = join(dir, `${run.id}.dat`);
    await writeFile(filePath, file.buffer, { mode: 0o600 });

    if (this.queue.enabled) {
      await this.queue.enqueue({ institutionId: principal.institutionId, runId: run.id, filePath });
      return { duplicate, run };
    }
    return { duplicate, run: await this.importer.processRun(principal.institutionId, run.id, filePath) };
  }

  /** Derniers imports de l'institution, du plus récent au plus ancien (sans le détail des erreurs). */
  async list(principal: Principal, limit = 50): Promise<Omit<ImportRun, 'errors'>[]> {
    return this.db.withInstitution(principal.institutionId, async (c) =>
      (await c.query(
        `SELECT id, connector, dataset, file_name, status, rows_total, rows_ok, rows_error, requested_by, created_at, finished_at
         FROM import_runs ORDER BY created_at DESC LIMIT $1`,
        [limit],
      )).rows,
    );
  }

  async get(principal: Principal, id: string): Promise<ImportRun> {
    if (!UUID.test(id)) throw new NotFoundException('Import introuvable.');
    const run = await this.db.withInstitution(principal.institutionId, async (c) =>
      (await c.query(`SELECT ${RUN_COLUMNS} FROM import_runs WHERE id = $1`, [id])).rows[0],
    );
    if (!run) throw new NotFoundException('Import introuvable.');
    return run;
  }
}
