import { loadConfig } from '../config';
import { TokenVerifier } from './token-verifier';

describe('TokenVerifier.issuer', () => {
  const config = loadConfig({ DATABASE_URL: 'postgres://x', AUTH_MODE: 'keycloak', KEYCLOAK_DISCOVERY_URL: 'http://kc:8080/realms/jatigi' });
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  it('lit l’émetteur public dans la découverte, une seule fois, et réessaie après un échec', async () => {
    const fetchMock = jest.fn()
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValue({ ok: true, json: async () => ({ issuer: 'https://kc.exemple.ml/realms/jatigi' }) });
    global.fetch = fetchMock as unknown as typeof fetch;
    const v = new TokenVerifier(config, jest.fn());
    await expect(v.issuer()).rejects.toThrow('ECONNREFUSED');
    await expect(v.issuer()).resolves.toBe('https://kc.exemple.ml/realms/jatigi');
    await v.issuer();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe('http://kc:8080/realms/jatigi/.well-known/openid-configuration');
  });
});
