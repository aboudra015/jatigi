import { Inject, Injectable } from '@nestjs/common';
import { createRemoteJWKSet, JWTPayload, jwtVerify, JWTVerifyGetKey } from 'jose';
import { APP_CONFIG, AppConfig } from '../config';

export interface VerifiedIdentity {
  userId: string;
  username: string;
  institutionCode: string;
  roles: string[];
}

/** Permet aux tests de fournir leurs propres clés à la place du serveur Keycloak. */
export const JWKS_RESOLVER = Symbol('JWKS_RESOLVER');

export class InvalidTokenError extends Error {}

/** Vérifie un jeton d'accès Keycloak : signature, émetteur, audience, expiration, claim institution. */
@Injectable()
export class TokenVerifier {
  private readonly jwks?: JWTVerifyGetKey;
  private issuerPromise?: Promise<string>;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(JWKS_RESOLVER) jwksOverride: JWTVerifyGetKey | null,
  ) {
    if (config.auth.mode === 'keycloak') {
      this.jwks = jwksOverride ?? createRemoteJWKSet(new URL(config.auth.jwksUrl!));
    }
  }

  /** Émetteur attendu : configuré, sinon lu une fois dans la découverte OpenID du realm (nouvel essai après un échec). */
  issuer(): Promise<string> {
    const { issuer, discoveryUrl } = this.config.auth;
    if (issuer) return Promise.resolve(issuer);
    if (!this.issuerPromise) {
      this.issuerPromise = fetch(`${discoveryUrl}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000) })
        .then(async (r) => {
          if (!r.ok) throw new Error(`découverte OpenID : HTTP ${r.status}`);
          const iss = ((await r.json()) as { issuer?: unknown }).issuer;
          if (typeof iss !== 'string' || !iss) throw new Error('découverte OpenID sans émetteur');
          return iss;
        })
        .catch((e) => {
          this.issuerPromise = undefined;
          throw e;
        });
    }
    return this.issuerPromise;
  }

  async verify(token: string): Promise<VerifiedIdentity> {
    if (!this.jwks) throw new InvalidTokenError('Vérification de jeton désactivée.');
    let issuer: string;
    try {
      issuer = await this.issuer();
    } catch (e) {
      throw new InvalidTokenError(`Serveur d’identité injoignable : ${(e as Error).message}`);
    }
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, this.jwks, {
        issuer,
        audience: this.config.auth.audience,
      }));
    } catch (e) {
      throw new InvalidTokenError(`Jeton refusé : ${(e as Error).message}`);
    }
    const institution = payload[this.config.auth.institutionClaim];
    if (typeof institution !== 'string' || !institution) {
      throw new InvalidTokenError(`Le jeton ne porte pas la claim « ${this.config.auth.institutionClaim} ».`);
    }
    const realmAccess = payload.realm_access as { roles?: unknown } | undefined;
    const roles = Array.isArray(realmAccess?.roles) ? realmAccess!.roles.filter((r): r is string => typeof r === 'string') : [];
    return {
      userId: String(payload.sub ?? ''),
      username: String(payload.preferred_username ?? payload.sub ?? ''),
      institutionCode: institution,
      roles,
    };
  }
}
