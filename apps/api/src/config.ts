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
  messaging: MessagingConfig;
}

export type MessagingProvider = 'simulation' | 'twilio' | 'orange';

export interface MessagingConfig {
  provider: MessagingProvider;
  /** Adresse publique de l'API, pour les accusés de réception et les réponses des clients. */
  publicUrl?: string;
  /** Secret attendu dans l'URL des rappels (simulation, Orange). Twilio est vérifié par sa signature. */
  webhookToken?: string;
  ratePerSecond: number;
  /** Heures sans envoi, heure locale : [début, fin[ ; null = pas de restriction. */
  quietHours: [number, number] | null;
  timeZone: string;
  /** off : pas de boucle d'envoi (tests, instance secondaire). */
  worker: 'on' | 'off';
  twilio?: { accountSid: string; authToken: string; smsFrom?: string; messagingServiceSid?: string; whatsappFrom?: string };
  orange?: { clientId: string; clientSecret: string; senderNumber: string; senderName?: string };
}

/** « 21-8 » → [21, 8] ; « off » ou vide → null. */
export function parseQuietHours(v: string | undefined): [number, number] | null {
  if (v === undefined) return [21, 8];
  if (!v || v === 'off') return null;
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(v.trim());
  if (!m || +m[1] > 23 || +m[2] > 23 || m[1] === m[2]) throw new Error('MESSAGING_QUIET_HOURS doit ressembler à « 21-8 » ou valoir « off ».');
  return [+m[1], +m[2]];
}

/**
 * auto (défaut) : la passerelle dont les identifiants sont présents — Twilio sur la plateforme de test,
 * Orange en production — sinon la simulation. Les deux à la fois : il faut choisir explicitement.
 */
export function chooseProvider(env: NodeJS.ProcessEnv): MessagingProvider {
  const asked = env.MESSAGING_PROVIDER || 'auto';
  if (asked !== 'auto') {
    if (!['simulation', 'twilio', 'orange'].includes(asked)) throw new Error('MESSAGING_PROVIDER doit valoir auto, simulation, twilio ou orange.');
    return asked as MessagingProvider;
  }
  const twilio = !!env.TWILIO_ACCOUNT_SID;
  const orange = !!env.ORANGE_CLIENT_ID;
  if (twilio && orange) throw new Error('Identifiants Twilio et Orange présents : précisez MESSAGING_PROVIDER.');
  return twilio ? 'twilio' : orange ? 'orange' : 'simulation';
}

function loadMessaging(env: NodeJS.ProcessEnv): MessagingConfig {
  const provider = chooseProvider(env);
  const ratePerSecond = Number(env.MESSAGING_RATE_PER_SECOND ?? 5);
  if (!(ratePerSecond > 0 && ratePerSecond <= 100)) throw new Error('MESSAGING_RATE_PER_SECOND doit être compris entre 1 et 100.');
  const webhookToken = env.MESSAGING_WEBHOOK_TOKEN || undefined;
  if (webhookToken && webhookToken.length < 24) throw new Error('MESSAGING_WEBHOOK_TOKEN doit faire au moins 24 caractères.');
  const cfg: MessagingConfig = {
    provider,
    publicUrl: (env.MESSAGING_PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '') || undefined,
    webhookToken,
    ratePerSecond,
    quietHours: parseQuietHours(env.MESSAGING_QUIET_HOURS),
    timeZone: env.MESSAGING_TIMEZONE ?? 'Africa/Bamako',
    worker: env.MESSAGING_WORKER === 'off' ? 'off' : 'on',
  };
  if (provider === 'twilio') {
    const { TWILIO_ACCOUNT_SID: accountSid, TWILIO_AUTH_TOKEN: authToken } = env;
    if (!accountSid || !authToken) throw new Error('TWILIO_ACCOUNT_SID et TWILIO_AUTH_TOKEN sont obligatoires avec Twilio.');
    if (!env.TWILIO_SMS_FROM && !env.TWILIO_MESSAGING_SERVICE_SID && !env.TWILIO_WHATSAPP_FROM) {
      throw new Error('Twilio : indiquez TWILIO_SMS_FROM, TWILIO_MESSAGING_SERVICE_SID ou TWILIO_WHATSAPP_FROM.');
    }
    cfg.twilio = { accountSid, authToken, smsFrom: env.TWILIO_SMS_FROM, messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID, whatsappFrom: env.TWILIO_WHATSAPP_FROM };
  }
  if (provider === 'orange') {
    const { ORANGE_CLIENT_ID: clientId, ORANGE_CLIENT_SECRET: clientSecret, ORANGE_SENDER_NUMBER: senderNumber } = env;
    if (!clientId || !clientSecret || !senderNumber) throw new Error('ORANGE_CLIENT_ID, ORANGE_CLIENT_SECRET et ORANGE_SENDER_NUMBER sont obligatoires avec Orange.');
    cfg.orange = { clientId, clientSecret, senderNumber: senderNumber.replace(/^\+|^00/, ''), senderName: env.ORANGE_SENDER_NAME || undefined };
  }
  return cfg;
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
    messaging: loadMessaging(env),
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
