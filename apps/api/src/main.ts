import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { loadConfig } from './config';

async function bootstrap() {
  const config = loadConfig();
  const app = await NestFactory.create(AppModule.register({ config }));
  app.setGlobalPrefix('api/v1', { exclude: ['', 'health'] });
  app.enableShutdownHooks();
  await app.listen(config.port);
  Logger.log(`API Jatigi démarrée sur le port ${config.port} (auth=${config.auth.mode}, imports=${config.importMode})`, 'Bootstrap');
}

bootstrap();
