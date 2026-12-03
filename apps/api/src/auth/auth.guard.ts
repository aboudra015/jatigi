import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash, timingSafeEqual } from 'crypto';
import { Request } from 'express';
import { APP_CONFIG, AppConfig } from '../config';
import { InstitutionsService } from '../institutions/institutions.service';
import { IS_PUBLIC, ROLES } from './auth.types';
import { InvalidTokenError, TokenVerifier, VerifiedIdentity } from './token-verifier';

/**
 * Garde globale : chaque requête doit porter une identité valide rattachée à une institution connue.
 * Mode keycloak : en-tête Authorization: Bearer <jeton>.
 * Mode dev (interdit en production) : en-têtes x-dev-user, x-dev-institution, x-dev-roles.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly verifier: TokenVerifier,
    private readonly institutions: InstitutionsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const identity = await this.identify(req);
    const institution = await this.institutions.findByCode(identity.institutionCode);
    if (!institution) throw new ForbiddenException(`Institution inconnue : ${identity.institutionCode}`);

    req.principal = { ...identity, institutionId: institution.id };

    const required = this.reflector.getAllAndOverride<string[]>(ROLES, targets);
    if (required?.length && !required.some((r) => identity.roles.includes(r))) {
      throw new ForbiddenException(`Rôle requis : ${required.join(' ou ')}`);
    }
    return true;
  }

  private async identify(req: Request): Promise<VerifiedIdentity> {
    if (this.config.auth.mode === 'dev') {
      const expected = this.config.auth.devToken;
      if (expected && !safeEqual(req.header('x-dev-token') ?? '', expected)) {
        throw new UnauthorizedException('En-tête x-dev-token absent ou invalide.');
      }
      const user = req.header('x-dev-user');
      const institutionCode = req.header('x-dev-institution');
      if (!user || !institutionCode) throw new UnauthorizedException('En-têtes x-dev-user et x-dev-institution requis.');
      const roles = (req.header('x-dev-roles') ?? '').split(',').map((r) => r.trim()).filter(Boolean);
      return { userId: user, username: user, institutionCode, roles };
    }
    const header = req.header('authorization') ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) throw new UnauthorizedException('Jeton Bearer manquant.');
    try {
      return await this.verifier.verify(token);
    } catch (e) {
      if (e instanceof InvalidTokenError) throw new UnauthorizedException(e.message);
      throw e;
    }
  }
}

/** Comparaison en temps constant, pour ne rien révéler du secret attendu. */
function safeEqual(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}
