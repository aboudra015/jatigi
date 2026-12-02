import { Body as RawBody, Controller, Get, Param, Post } from '@nestjs/common';
import { Principal, Role, Roles } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { Body } from '../common/body';
import { KYC_DECISIONS, KycService, RISK_LEVELS } from './kyc.service';

@Controller()
export class KycController {
  constructor(private readonly kyc: KycService) {}

  /** Seule la conformité enregistre une revue : le chargé de clientèle la consulte. */
  @Post('customers/:id/kyc-reviews')
  @Roles(Role.Compliance)
  review(@CurrentPrincipal() principal: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    const b = new Body(raw);
    return this.kyc.review(principal, id, {
      decision: b.enum('decision', KYC_DECISIONS),
      riskLevel: b.enum('riskLevel', RISK_LEVELS),
      pep: b.boolean('pep'),
      notes: b.string('notes', 4000),
    });
  }

  @Get('customers/:id/kyc-reviews')
  @Roles(Role.Agent, Role.Compliance, Role.Admin)
  history(@CurrentPrincipal() principal: Principal, @Param('id') id: string) {
    return this.kyc.history(principal, id);
  }

  @Get('kyc/worklist')
  @Roles(Role.Compliance, Role.Admin)
  worklist(@CurrentPrincipal() principal: Principal) {
    return this.kyc.worklist(principal);
  }
}
