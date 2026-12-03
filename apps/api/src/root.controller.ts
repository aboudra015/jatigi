import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { Public } from './auth/auth.types';
import { TokenVerifier } from './auth/token-verifier';
import { APP_CONFIG, AppConfig } from './config';

@Controller()
export class RootController {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig, private readonly tokens: TokenVerifier) {}

  /** Présentation de l'API : ce qu'est le service et où trouver les routes. */
  @Get()
  @Public()
  index() {
    return {
      service: 'Jatigi API',
      description: 'CRM pour banques et assurances de l’UEMOA — instance de démonstration, données fictives uniquement.',
      version: '0.8.0',
      health: '/health',
      routes: {
        'GET /api/v1/auth/config': 'Mode de connexion attendu par l’interface',
        'GET /api/v1/customers?q=': 'Recherche de clients',
        'GET /api/v1/customers/:id': 'Fiche client 360° avec comptes',
        'GET /api/v1/imports': 'Historique des imports',
        'GET /api/v1/imports/connectors': 'Connecteurs SIB disponibles',
        'POST /api/v1/imports/:connecteur/:jeu': 'Import d’un arrêté de fin de journée (champ « file »)',
        'GET /api/v1/imports/:id': 'Suivi d’un import',
      },
      documentation: 'https://github.com/aboudra015/jatigi#readme',
    };
  }

  /** Lu par l'interface web avant la connexion : aucun secret n'y figure. */
  @Get('auth/config')
  @Public()
  async authConfig() {
    const { mode, webClientId } = this.config.auth;
    if (mode !== 'keycloak') return { mode, tokenRequired: !!this.config.auth.devToken };
    try {
      return { mode, keycloak: { authority: await this.tokens.issuer(), clientId: webClientId } };
    } catch {
      throw new ServiceUnavailableException('Le serveur d’identité ne répond pas encore. Réessayez dans un instant.');
    }
  }
}
