/** Worker d'import : consomme la file Redis et traite les fichiers d'arrêté déposés par l'API. */
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import { WorkerModule } from './app.module';
import { loadConfig } from './config';
import { FileImporter } from './imports/file-importer.service';
import { IMPORT_QUEUE_NAME, ImportJob } from './imports/import-queue';

async function bootstrap() {
  const config = loadConfig();
  if (!config.redisUrl) throw new Error('Le worker exige REDIS_URL.');
  const app = await NestFactory.createApplicationContext(WorkerModule.register(config));
  const importer = app.get(FileImporter);
  const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });

  const worker = new Worker<ImportJob>(
    IMPORT_QUEUE_NAME,
    async (job) => {
      const run = await importer.processRun(job.data.institutionId, job.data.runId, job.data.filePath);
      return { status: run.status, ok: run.rows_ok, errors: run.rows_error };
    },
    { connection, concurrency: 2 },
  );
  worker.on('failed', (job, err) => Logger.error(`Job ${job?.id} en échec : ${err.message}`, 'Worker'));
  Logger.log('Worker d’import démarré.', 'Worker');

  const stop = async () => {
    await worker.close();
    await connection.quit();
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

bootstrap();
