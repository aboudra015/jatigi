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

  it('passe en import immédiat sans Redis', () => {
    expect(loadConfig(base).importMode).toBe('inline');
  });
});
