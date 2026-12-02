/** Configuration lue une seule fois depuis l'environnement. */
export type AuthMode = 'keycloak' | 'dev';
export type ImportMode = 'queue' | 'inline';

export interface AppConfig {
  nodeEnv: string;
  port: number;
  databaseUrl: string;
  redisUrl?: string;
  importMode: ImportMode;
  importDir: string;
  maxUploadBytes: number;
  /** Dossier du build de l'interface web, servi à la racine. Absent : API seule. */
  webDir?: string;
  auth: {
    mode: AuthMode;
    issuer?: string;
    /**
     * Adresse interne du realm (ex. http://keycloak:8080/realms/jatigi). L'émetteur public est alors lu dans la
     * découverte OpenID au premier besoin, et les clés sont prises sur le réseau interne.
     */
    discoveryUrl?: string;
    audience?: string;
    jwksUrl?: string;
    institutionClaim: string;
    /** Mode dev : secret à présenter dans l'en-tête x-dev-token (obligatoire hors poste de développement). */
    devToken?: string;
    /** Client Keycloak public utilisé par l'interface web (flux PKCE). */
    webClientId: string;
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const mode = (env.AUTH_MODE ?? 'keycloak') as AuthMode;
  if (mode !== 'keycloak' && mode !== 'dev') throw new Error(`AUTH_MODE inconnu : ${mode}`);
  if (mode === 'dev' && nodeEnv === 'production') {
    throw new Error('AUTH_MODE=dev est interdit en production.');
  }
  const devToken = env.DEV_AUTH_TOKEN;
  if (mode === 'dev' && devToken !== undefined && devToken.length < 32) {
    throw new Error('DEV_AUTH_TOKEN doit faire au moins 32 caractères.');
  }
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL est obligatoire.');

  const importMode = (env.IMPORT_MODE ?? (env.REDIS_URL ? 'queue' : 'inline')) as ImportMode;
  if (importMode === 'queue' && !env.REDIS_URL) throw new Error('IMPORT_MODE=queue exige REDIS_URL.');

  const issuer = env.KEYCLOAK_ISSUER || undefined;
  const discoveryUrl = env.KEYCLOAK_DISCOVERY_URL?.replace(/\/+$/, '') || undefined;
  if (mode === 'keycloak' && !issuer && !discoveryUrl) {
    throw new Error('KEYCLOAK_ISSUER (ou KEYCLOAK_DISCOVERY_URL) est obligatoire en mode keycloak.');
  }
  const keysBase = discoveryUrl ?? issuer;

  return {
    nodeEnv,
    port: Number(env.PORT ?? 3000),
    databaseUrl,
    redisUrl: env.REDIS_URL,
    importMode,
    importDir: env.IMPORT_DIR ?? '/tmp/jatigi-imports',
    maxUploadBytes: Number(env.MAX_UPLOAD_MB ?? 50) * 1024 * 1024,
    webDir: env.WEB_DIR || undefined,
    auth: {
      mode,
      issuer,
      discoveryUrl,
      audience: env.KEYCLOAK_AUDIENCE,
      // Keycloak publie ses clés à cette adresse par défaut.
      jwksUrl: env.KEYCLOAK_JWKS_URL ?? (keysBase ? `${keysBase}/protocol/openid-connect/certs` : undefined),
      institutionClaim: env.KEYCLOAK_INSTITUTION_CLAIM ?? 'institution',
      devToken,
      webClientId: env.KEYCLOAK_WEB_CLIENT_ID ?? 'jatigi-web',
    },
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
