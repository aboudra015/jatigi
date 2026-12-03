import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { APP_CONFIG, AppConfig } from '../config';

/**
 * Accès à PostgreSQL avec le rôle applicatif.
 * Toute lecture ou écriture de données client passe par withInstitution(),
 * qui pose app.institution_id pour la transaction : la RLS de PostgreSQL filtre alors les lignes.
 */
@Injectable()
export class DbService implements OnModuleDestroy {
  readonly pool: Pool;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.pool = new Pool({ connectionString: config.databaseUrl, max: 10 });
  }

  /** Requête hors périmètre institution (réservée au référentiel des institutions). */
  async query<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.pool.query(sql, params)).rows as T[];
  }

  async withInstitution<T>(institutionId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // set_config(..., true) : la valeur ne vit que le temps de la transaction.
      await client.query("SELECT set_config('app.institution_id', $1, true)", [institutionId]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
