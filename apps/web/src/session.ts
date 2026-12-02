/**
 * Session de l'utilisateur, conservée le temps de l'onglet (sessionStorage).
 * Deux modes, selon la configuration de l'API :
 *  - keycloak : jeton d'accès obtenu par le flux OIDC « code + PKCE » ;
 *  - dev : identité déclarée + secret de démonstration (instances de démo uniquement).
 */
import { UserManager } from 'oidc-client-ts';

export type AuthConfig =
  | { mode: 'keycloak'; keycloak: { authority: string; clientId: string } }
  | { mode: 'dev'; tokenRequired: boolean };

export interface Session {
  kind: 'keycloak' | 'dev';
  username: string;
  institution: string;
  roles: string[];
  accessToken?: string;
  devToken?: string;
}

const KEY = 'jatigi.session';

export const ROLE_LABELS: Record<string, string> = {
  'charge-clientele': 'Chargé de clientèle',
  conformite: 'Conformité',
  'analyste-credit': 'Analyste crédit',
  'gestionnaire-sinistres': 'Gestionnaire sinistres',
  'jatigi-admin': 'Administrateur',
};

export function loadSession(): Session | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export function saveSession(s: Session) {
  sessionStorage.setItem(KEY, JSON.stringify(s));
}

export function clearSession() {
  sessionStorage.removeItem(KEY);
}

export const hasRole = (s: Session | null, ...roles: string[]) => !!s && roles.some((r) => s.roles.includes(r));

let config: Promise<AuthConfig> | undefined;
export function getAuthConfig(): Promise<AuthConfig> {
  config ??= fetch('/api/v1/auth/config').then((r) => {
    if (!r.ok) throw new Error('Le serveur Jatigi ne répond pas. Réessayez dans un instant.');
    return r.json();
  });
  return config;
}

export function userManager(cfg: Extract<AuthConfig, { mode: 'keycloak' }>) {
  return new UserManager({
    authority: cfg.keycloak.authority,
    client_id: cfg.keycloak.clientId,
    redirect_uri: `${window.location.origin}/connexion/retour`,
    post_logout_redirect_uri: `${window.location.origin}/connexion`,
    response_type: 'code',
    scope: 'openid profile',
  });
}

/** Lit les claims utiles du jeton d'accès (la signature est vérifiée par l'API, pas ici). */
export function sessionFromAccessToken(token: string): Session {
  const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
  return {
    kind: 'keycloak',
    accessToken: token,
    username: payload.preferred_username ?? payload.sub,
    institution: payload.institution ?? '',
    roles: payload.realm_access?.roles ?? [],
  };
}
