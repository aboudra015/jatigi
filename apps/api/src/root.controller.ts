import { Controller, Get } from '@nestjs/common';
import { Public } from './auth/auth.types';

/** Page d'accueil de l'API : ce qu'est le service et où trouver les routes. */
@Controller()
export class RootController {
  @Get()
  @Public()
  index() {
    return {
      service: 'Jatigi API',
      description: 'CRM pour banques et assurances de l’UEMOA — instance de démonstration, données fictives uniquement.',
      version: process.env.npm_package_version ?? '0.1.0',
      health: '/health',
      routes: {
        'GET /api/v1/customers?q=': 'Recherche de clients',
        'GET /api/v1/customers/:id': 'Fiche client 360° avec comptes',
        'GET /api/v1/imports/connectors': 'Connecteurs SIB disponibles',
        'POST /api/v1/imports/:connecteur/:jeu': 'Import d’un arrêté de fin de journée (champ « file »)',
        'GET /api/v1/imports/:id': 'Suivi d’un import',
      },
      authentication: 'Routes /api/v1 protégées : jeton Keycloak, ou en-têtes x-dev-* en mode démonstration.',
      documentation: 'https://github.com/aboudra015/jatigi#readme',
    };
  }
}
