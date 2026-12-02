import { loadConfig } from './config';

const base = { DATABASE_URL: 'postgres://x', AUTH_MODE: 'dev' };

describe('loadConfig', () => {
  it('interdit le mode dev en production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow('interdit en production');
  });

  it('exige un secret dev d’au moins 32 caractères', () => {
    expect(() => loadConfig({ ...base, DEV_AUTH_TOKEN: 'court' })).toThrow('32 caractères');
    expect(loadConfig({ ...base, DEV_AUTH_TOKEN: 'x'.repeat(32) }).auth.devToken).toHaveLength(32);
  });

  it('exige l’émetteur Keycloak en mode keycloak', () => {
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x', AUTH_MODE: 'keycloak' })).toThrow('KEYCLOAK_ISSUER');
  });

  it('accepte une adresse interne de découverte à la place de l’émetteur', () => {
    const c = loadConfig({ DATABASE_URL: 'postgres://x', AUTH_MODE: 'keycloak', KEYCLOAK_DISCOVERY_URL: 'http://kc:8080/realms/jatigi/' });
    expect(c.auth.issuer).toBeUndefined();
    expect(c.auth.jwksUrl).toBe('http://kc:8080/realms/jatigi/protocol/openid-connect/certs');
  });

  it('passe en import immédiat sans Redis', () => {
    expect(loadConfig(base).importMode).toBe('inline');
  });
});
