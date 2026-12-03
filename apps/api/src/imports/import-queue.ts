import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { APP_CONFIG, AppConfig } from '../config';

export const IMPORT_QUEUE_NAME = 'jatigi-imports';

export interface ImportJob {
  institutionId: string;
  runId: string;
  filePath: string;
}

/** File d'attente des imports (mode « queue ») : l'API dépose le travail, le worker le traite. */
@Injectable()
export class ImportQueue implements OnModuleDestroy {
  private readonly queue?: Queue<ImportJob>;
  private readonly connection?: IORedis;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    if (config.importMode === 'queue') {
      this.connection = new IORedis(config.redisUrl!, { maxRetriesPerRequest: null });
      this.queue = new Queue<ImportJob>(IMPORT_QUEUE_NAME, { connection: this.connection });
    }
  }

  get enabled(): boolean {
    return !!this.queue;
  }

  async enqueue(job: ImportJob): Promise<void> {
    if (!this.queue) throw new Error('File d’attente désactivée (IMPORT_MODE=inline).');
    // jobId = runId : un même import ne peut pas être mis deux fois en file.
    await this.queue.add('import-file', job, {
      jobId: job.runId,
      attempts: 3,
      backoff: { type: 'exponential', delay: 10_000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    });
  }

  async onModuleDestroy() {
    await this.queue?.close();
    await this.connection?.quit();
  }
}
