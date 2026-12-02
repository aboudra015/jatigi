import { DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { MulterModule } from '@nestjs/platform-express';
import { ServeStaticModule } from '@nestjs/serve-static';
import { JWTVerifyGetKey } from 'jose';
import { memoryStorage } from 'multer';
import { AuditService } from './audit/audit.service';
import { AuthGuard } from './auth/auth.guard';
import { JWKS_RESOLVER, TokenVerifier } from './auth/token-verifier';
import { APP_CONFIG, AppConfig, loadConfig } from './config';
import { CustomersController } from './customers/customers.controller';
import { CustomersService } from './customers/customers.service';
import { DbService } from './db/db.service';
import { HealthController } from './health.controller';
import { FileImporter } from './imports/file-importer.service';
import { ImportQueue } from './imports/import-queue';
import { ImportsController } from './imports/imports.controller';
import { ImportsService } from './imports/imports.service';
import { InstitutionsService } from './institutions/institutions.service';
import { RootController } from './root.controller';
import { ComplaintsController } from './complaints/complaints.controller';
import { ComplaintsService } from './complaints/complaints.service';
import { KycController } from './kyc/kyc.controller';
import { KycService } from './kyc/kyc.service';
import { SettingsService } from './settings/settings.service';
import { SalesController } from './sales/sales.controller';
import { SalesService } from './sales/sales.service';
import { CreditController } from './credit/credit.controller';
import { CreditService } from './credit/credit.service';
import { CampaignsController } from './campaigns/campaigns.controller';
import { CampaignsService } from './campaigns/campaigns.service';
import { CollectionsController } from './collections/collections.controller';
import { CollectionsService } from './collections/collections.service';
import { InsuranceController } from './insurance/insurance.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { DashboardService } from './dashboard/dashboard.service';
import { MessagingController } from './messaging/messaging.controller';
import { MessagingService } from './messaging/messaging.service';
import { InsuranceService } from './insurance/insurance.service';

export interface AppModuleOptions {
  config?: AppConfig;
  /** Tests uniquement : clés de signature à utiliser à la place de celles de Keycloak. */
  jwks?: JWTVerifyGetKey;
}

/** Services partagés par l'API et par le worker d'import. */
export function coreProviders(config: AppConfig, jwks?: JWTVerifyGetKey) {
  return [
    { provide: APP_CONFIG, useValue: config },
    { provide: JWKS_RESOLVER, useValue: jwks ?? null },
    DbService,
    AuditService,
    InstitutionsService,
    FileImporter,
  ];
}

@Module({})
export class AppModule {
  static register(options: AppModuleOptions = {}): DynamicModule {
    const config = options.config ?? loadConfig();
    return {
      module: AppModule,
      imports: [
        MulterModule.register({ storage: memoryStorage(), limits: { fileSize: config.maxUploadBytes, files: 1 } }),
        // Interface web : fichiers statiques à la racine, renvoi vers index.html pour les routes du navigateur.
        ...(config.webDir
          ? [ServeStaticModule.forRoot({ rootPath: config.webDir, exclude: ['/api/{*path}', '/health'] })]
          : []),
      ],
      controllers: [RootController, HealthController, CustomersController, ImportsController, KycController, ComplaintsController, SalesController, CreditController, CollectionsController, CampaignsController, InsuranceController, DashboardController, MessagingController],
      providers: [
        ...coreProviders(config, options.jwks),
        TokenVerifier,
        ImportQueue,
        ImportsService,
        CustomersService,
        SettingsService,
        KycService,
        ComplaintsService,
        SalesService,
        CreditService,
        CollectionsService,
        CampaignsService,
        InsuranceService,
        DashboardService,
        MessagingService,
        { provide: APP_GUARD, useClass: AuthGuard },
      ],
    };
  }
}

/** Module du worker et de l'outil en ligne de commande : pas de HTTP, pas d'authentification. */
@Module({})
export class WorkerModule {
  static register(config: AppConfig = loadConfig()): DynamicModule {
    return { module: WorkerModule, providers: [...coreProviders(config), ImportQueue, ImportsService] };
  }
}
