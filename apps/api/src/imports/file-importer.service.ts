import { Injectable, Logger } from '@nestjs/common';
import { readFile } from 'fs/promises';
import { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { DbService } from '../db/db.service';
import { findConnector } from './connectors';
import { Dataset, FileFormatError, MappedRow, parseFile } from './mapping';

/** Nombre maximal d'erreurs conservées par import (les compteurs restent exacts). */
const MAX_STORED_ERRORS = 200;

export interface ImportRun {
  id: string;
  connector: string;
  dataset: Dataset;
  file_name: string;
  status: string;
  rows_total: number;
  rows_ok: number;
  rows_error: number;
  errors: { line: number; message: string }[];
  requested_by: string;
  created_at: string;
  finished_at: string | null;
}

export const RUN_COLUMNS =
  'id, connector, dataset, file_name, status, rows_total, rows_ok, rows_error, errors, requested_by, created_at, finished_at';

/**
 * Traite un fichier d'arrêté déjà enregistré : lecture, contrôle ligne par ligne, puis mise à jour
 * idempotente des clients ou des comptes. Une ligne en erreur n'empêche pas les autres d'être importées.
 */
@Injectable()
export class FileImporter {
  private readonly logger = new Logger(FileImporter.name);

  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  async processRun(institutionId: string, runId: string, filePath: string): Promise<ImportRun> {
    const run = await this.db.withInstitution(institutionId, async (c) => {
      const r = (await c.query(`UPDATE import_runs SET status = 'RUNNING' WHERE id = $1 AND status = 'QUEUED' RETURNING ${RUN_COLUMNS}, created_at AS source_time`, [runId])).rows[0];
      return r as (ImportRun & { source_time: Date }) | undefined;
    });
    if (!run) throw new Error(`Import ${runId} introuvable ou déjà traité.`);

    try {
      const mapping = findConnector(run.connector)?.datasets[run.dataset];
      if (!mapping) throw new FileFormatError(`Connecteur ${run.connector} sans jeu de données ${run.dataset}.`);
      const parsed = parseFile(await readFile(filePath), mapping);

      return await this.db.withInstitution(institutionId, async (c) => {
        const errors = [...parsed.errors];
        let ok = 0;
        for (const { line, value } of parsed.rows) {
          const problem = run.dataset === 'customers' ? checkCustomer(value) : undefined;
          if (problem) {
            errors.push({ line, message: problem });
            continue;
          }
          await c.query('SAVEPOINT row');
          try {
            if (run.dataset === 'customers') await upsertCustomer(c, institutionId, value, run.source_time);
            else if (run.dataset === 'accounts') await upsertAccount(c, institutionId, value, run.source_time);
            else await upsertArrear(c, institutionId, value, run.source_time);
            await c.query('RELEASE SAVEPOINT row');
            ok++;
          } catch (e) {
            await c.query('ROLLBACK TO SAVEPOINT row');
            errors.push({ line, message: (e as Error).message });
          }
        }
        errors.sort((a, b) => a.line - b.line);
        // Le fichier des impayés est la liste complète du jour : un impayé absent est régularisé.
        // Par prudence, on ne régularise rien si une ligne est en erreur (elle pourrait être l'absente).
        if (run.dataset === 'arrears' && errors.length === 0) {
          await c.query(
            `UPDATE arrears SET status = 'SETTLED', settled_at = now()
             WHERE status <> 'SETTLED' AND source_updated_at < $1`,
            [run.source_time],
          );
        }
        const status = errors.length ? 'DONE_WITH_ERRORS' : 'DONE';
        const done = (
          await c.query(
            `UPDATE import_runs SET status = $2, rows_total = $3, rows_ok = $4, rows_error = $5, errors = $6, finished_at = now()
             WHERE id = $1 RETURNING ${RUN_COLUMNS}`,
            [runId, status, parsed.total, ok, errors.length, JSON.stringify(errors.slice(0, MAX_STORED_ERRORS))],
          )
        ).rows[0] as ImportRun;
        await this.audit.record(c, {
          institutionId,
          actor: run.requested_by,
          action: 'IMPORT',
          entity: run.dataset,
          entityId: runId,
          details: { connector: run.connector, file: run.file_name, total: parsed.total, ok, errors: errors.length },
        });
        this.logger.log(`Import ${runId} (${run.dataset}) : ${ok}/${parsed.total} lignes importées.`);
        return done;
      });
    } catch (e) {
      const message = e instanceof FileFormatError ? e.message : `Erreur technique : ${(e as Error).message}`;
      this.logger.error(`Import ${runId} en échec : ${message}`);
      return this.db.withInstitution(institutionId, async (c) =>
        (await c.query(
          `UPDATE import_runs SET status = 'FAILED', errors = $2, finished_at = now() WHERE id = $1 RETURNING ${RUN_COLUMNS}`,
          [runId, JSON.stringify([{ line: 0, message }])],
        )).rows[0] as ImportRun,
      );
    }
  }
}

function checkCustomer(v: MappedRow): string | undefined {
  if (v.kind === 'PERSON' && !v.last_name) return 'Personne physique sans nom';
  if (v.kind === 'COMPANY' && !v.company_name) return 'Personne morale sans raison sociale';
  return undefined;
}

/**
 * Ne remplace jamais une donnée plus récente par une donnée d'un arrêté plus ancien.
 * Le statut KYC d'un client déjà revu par la conformité dans Jatigi n'est plus repris du SIB.
 */
async function upsertCustomer(c: PoolClient, institutionId: string, v: MappedRow, sourceTime: Date) {
  await c.query(
    `INSERT INTO customers (institution_id, external_ref, kind, first_name, last_name, company_name, birth_date,
       phone, email, branch_code, segment, kyc_status, source_updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, coalesce($12, 'PENDING'), $13)
     ON CONFLICT (institution_id, external_ref) DO UPDATE SET
       kind = EXCLUDED.kind, first_name = EXCLUDED.first_name, last_name = EXCLUDED.last_name,
       company_name = EXCLUDED.company_name, birth_date = EXCLUDED.birth_date, phone = EXCLUDED.phone,
       email = EXCLUDED.email, branch_code = EXCLUDED.branch_code, segment = EXCLUDED.segment,
       kyc_status = CASE WHEN customers.kyc_reviewed_at IS NULL THEN EXCLUDED.kyc_status ELSE customers.kyc_status END,
       source_updated_at = EXCLUDED.source_updated_at, updated_at = now()
     WHERE customers.source_updated_at IS NULL OR customers.source_updated_at <= EXCLUDED.source_updated_at`,
    [institutionId, v.external_ref, v.kind, v.first_name, v.last_name, v.company_name, v.birth_date,
      v.phone, v.email, v.branch_code, v.segment, v.kyc_status, sourceTime],
  );
}

async function upsertAccount(c: PoolClient, institutionId: string, v: MappedRow, sourceTime: Date) {
  const customer = (await c.query('SELECT id FROM customers WHERE external_ref = $1', [v.customer_ref])).rows[0];
  if (!customer) throw new Error(`Client ${v.customer_ref} inconnu : importer les clients avant les comptes`);
  await c.query(
    `INSERT INTO accounts (institution_id, customer_id, external_ref, product_code, currency, balance, status, opened_at, source_updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (institution_id, external_ref) DO UPDATE SET
       customer_id = EXCLUDED.customer_id, product_code = EXCLUDED.product_code, currency = EXCLUDED.currency,
       balance = EXCLUDED.balance, status = EXCLUDED.status, opened_at = EXCLUDED.opened_at,
       source_updated_at = EXCLUDED.source_updated_at, updated_at = now()
     WHERE accounts.source_updated_at IS NULL OR accounts.source_updated_at <= EXCLUDED.source_updated_at`,
    [institutionId, customer.id, v.external_ref, v.product_code, v.currency ?? 'XOF', v.balance, v.status, v.opened_at, sourceTime],
  );
}

/** Impayé d'un compte : créé, mis à jour, ou rouvert s'il avait été régularisé. */
async function upsertArrear(c: PoolClient, institutionId: string, v: MappedRow, sourceTime: Date) {
  const account = (await c.query('SELECT id, customer_id FROM accounts WHERE external_ref = $1', [v.account_ref])).rows[0];
  if (!account) throw new Error(`Compte ${v.account_ref} inconnu : importer les comptes avant les impayés`);
  await c.query(
    `INSERT INTO arrears (institution_id, account_id, customer_id, amount_due, currency, days_past_due, source_updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (institution_id, account_id) DO UPDATE SET
       amount_due = EXCLUDED.amount_due, currency = EXCLUDED.currency, days_past_due = EXCLUDED.days_past_due,
       source_updated_at = EXCLUDED.source_updated_at,
       status = CASE WHEN arrears.status = 'SETTLED' THEN 'OPEN' ELSE arrears.status END,
       first_seen_at = CASE WHEN arrears.status = 'SETTLED' THEN now() ELSE arrears.first_seen_at END,
       settled_at = NULL
     WHERE arrears.source_updated_at <= EXCLUDED.source_updated_at`,
    [institutionId, account.id, account.customer_id, v.amount_due, v.currency ?? 'XOF', Number(v.days_past_due), sourceTime],
  );
}
