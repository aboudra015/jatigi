import { BadRequestException, Body as RawBody, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Principal, Role, Roles } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { Body } from '../common/body';
import {
  CLAIM_FILTERS, FREQUENCIES, INTERMEDIARY_KINDS, InsuranceService, POLICY_FILTERS, PREMIUM_STATUSES, PRODUCTS,
} from './insurance.service';

const SELLERS = [Role.Agent, Role.Admin];
const READERS = [Role.Agent, Role.Claims, Role.Compliance, Role.Admin];

function requireNumber(b: Body, name: string, min: number, max: number): number {
  const v = b.optionalNumber(name, min, max);
  if (v === null) throw new BadRequestException(`« ${name} » est obligatoire.`);
  return v;
}
function requireDate(b: Body, name: string): string {
  const v = b.optionalDate(name);
  if (!v) throw new BadRequestException(`« ${name} » est obligatoire (AAAA-MM-JJ).`);
  return v;
}

@Controller()
export class InsuranceController {
  constructor(private readonly insurance: InsuranceService) {}

  // Intermédiaires
  @Get('intermediaries')
  @Roles(...READERS)
  intermediaries(@CurrentPrincipal() p: Principal) {
    return this.insurance.intermediaries(p);
  }

  @Post('intermediaries')
  @Roles(Role.Admin)
  createIntermediary(@CurrentPrincipal() p: Principal, @RawBody() raw: unknown) {
    const b = new Body(raw);
    return this.insurance.createIntermediary(p, {
      code: b.string('code', 20), name: b.string('name', 200), kind: b.enum('kind', INTERMEDIARY_KINDS),
      phone: b.optionalString('phone', 30), email: b.optionalString('email', 200), commissionRatePct: b.optionalNumber('commissionRatePct', 0, 100),
    });
  }

  // Polices
  @Post('policies')
  @Roles(...SELLERS)
  createPolicy(@CurrentPrincipal() p: Principal, @RawBody() raw: unknown) {
    const b = new Body(raw);
    return this.insurance.createPolicy(p, {
      customerId: b.string('customerId', 64), product: b.enum('product', PRODUCTS), policyNumber: b.optionalString('policyNumber', 40),
      intermediaryId: b.optionalString('intermediaryId', 64), startDate: requireDate(b, 'startDate'), endDate: requireDate(b, 'endDate'),
      premiumAmount: requireNumber(b, 'premiumAmount', 0, 1e13), premiumFrequency: b.enum('premiumFrequency', FREQUENCIES),
      insuredAmount: b.optionalNumber('insuredAmount', 0, 1e15),
    });
  }

  @Get('policies')
  @Roles(...READERS)
  policies(@CurrentPrincipal() p: Principal, @Query('filter') filter = 'active', @Query('customerId') customerId?: string) {
    if (!POLICY_FILTERS.includes(filter as (typeof POLICY_FILTERS)[number])) throw new BadRequestException(`filter doit valoir : ${POLICY_FILTERS.join(', ')}.`);
    return this.insurance.policies(p, filter as (typeof POLICY_FILTERS)[number], customerId);
  }

  @Get('policies/:id')
  @Roles(...READERS)
  policy(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.insurance.getPolicy(p, id);
  }

  @Post('policies/:id/renew')
  @Roles(...SELLERS)
  renew(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    return this.insurance.renew(p, id, requireDate(new Body(raw), 'endDate'));
  }

  @Post('policies/:id/premium-status')
  @Roles(...SELLERS)
  premium(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    return this.insurance.setPremiumStatus(p, id, new Body(raw).enum('premiumStatus', PREMIUM_STATUSES));
  }

  @Post('policies/:id/cancel')
  @Roles(Role.Admin)
  cancel(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    return this.insurance.cancel(p, id, new Body(raw).string('reason', 1000));
  }

  // Bancassurance
  @Post('loan-applications/:id/insurance')
  @Roles(...SELLERS)
  insureLoan(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    const b = new Body(raw);
    return this.insurance.insureLoan(p, id, {
      intermediaryId: b.optionalString('intermediaryId', 64), premiumAmount: requireNumber(b, 'premiumAmount', 0, 1e13),
      premiumFrequency: b.enum('premiumFrequency', FREQUENCIES),
    });
  }

  @Get('bancassurance/opportunities')
  @Roles(...SELLERS, Role.Compliance)
  opportunities(@CurrentPrincipal() p: Principal) {
    return this.insurance.bancassuranceOpportunities(p);
  }

  // Sinistres
  @Post('claims')
  @Roles(...SELLERS, Role.Claims)
  declare(@CurrentPrincipal() p: Principal, @RawBody() raw: unknown) {
    const b = new Body(raw);
    return this.insurance.declareClaim(p, {
      policyId: b.string('policyId', 64), occurredOn: requireDate(b, 'occurredOn'), description: b.string('description', 4000),
      estimatedAmount: b.optionalNumber('estimatedAmount', 0, 1e13),
    });
  }

  @Get('claims')
  @Roles(...READERS)
  claims(@CurrentPrincipal() p: Principal, @Query('filter') filter = 'open', @Query('customerId') customerId?: string) {
    if (!CLAIM_FILTERS.includes(filter as (typeof CLAIM_FILTERS)[number])) throw new BadRequestException(`filter doit valoir : ${CLAIM_FILTERS.join(', ')}.`);
    return this.insurance.claims(p, filter as (typeof CLAIM_FILTERS)[number], customerId);
  }

  @Get('claims/:id')
  @Roles(...READERS)
  claim(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.insurance.getClaim(p, id);
  }

  @Post('claims/:id/review')
  @Roles(Role.Claims)
  review(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.insurance.startClaimReview(p, id);
  }

  @Post('claims/:id/decision')
  @Roles(Role.Claims)
  decide(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    const b = new Body(raw);
    return this.insurance.decideClaim(p, id, b.enum('decision', ['ACCEPTED', 'REJECTED'] as const), b.string('note', 4000));
  }

  @Post('claims/:id/settle')
  @Roles(Role.Claims)
  settle(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    const b = new Body(raw);
    return this.insurance.settleClaim(p, id, requireNumber(b, 'amount', 0, 1e13), b.optionalString('note', 2000));
  }

  @Post('claims/:id/notes')
  @Roles(...READERS)
  note(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    return this.insurance.claimNote(p, id, new Body(raw).string('text', 4000));
  }
}
