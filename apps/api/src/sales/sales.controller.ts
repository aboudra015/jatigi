import { BadRequestException, Body as RawBody, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Principal, Role, Roles } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { Body } from '../common/body';
import { INTERACTION_KINDS, PRODUCTS, SalesService, STAGES } from './sales.service';

const ALL = [Role.Agent, Role.Compliance, Role.Admin];
const SELLERS = [Role.Agent, Role.Admin];

@Controller()
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  @Post('customers/:id/interactions')
  @Roles(...SELLERS)
  addInteraction(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    const b = new Body(raw);
    const occurredAt = b.optionalString('occurredAt', 40);
    if (occurredAt && Number.isNaN(Date.parse(occurredAt))) throw new BadRequestException('« occurredAt » doit être une date ISO.');
    return this.sales.addInteraction(p, id, {
      kind: b.enum('kind', INTERACTION_KINDS),
      summary: b.string('summary', 4000),
      occurredAt,
      nextAction: b.optionalString('nextAction', 300),
      nextActionOn: b.optionalDate('nextActionOn'),
    });
  }

  @Get('customers/:id/interactions')
  @Roles(...ALL)
  interactions(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.sales.interactions(p, id);
  }

  @Post('interactions/:id/done')
  @Roles(...SELLERS)
  done(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.sales.completeAction(p, id);
  }

  @Get('agenda')
  @Roles(...SELLERS)
  agenda(@CurrentPrincipal() p: Principal) {
    return this.sales.agenda(p);
  }

  @Post('opportunities')
  @Roles(...SELLERS)
  create(@CurrentPrincipal() p: Principal, @RawBody() raw: unknown) {
    const b = new Body(raw);
    return this.sales.createOpportunity(p, {
      customerId: b.string('customerId', 64),
      product: b.enum('product', PRODUCTS),
      title: b.string('title', 200),
      amount: b.optionalNumber('amount', 0, 1e13),
      expectedCloseOn: b.optionalDate('expectedCloseOn'),
    });
  }

  @Get('opportunities')
  @Roles(...ALL)
  list(@CurrentPrincipal() p: Principal, @Query('mine') mine?: string, @Query('customerId') customerId?: string, @Query('all') all?: string) {
    return this.sales.listOpportunities(p, { mine: mine === '1', customerId, open: all !== '1' });
  }

  @Get('opportunities/summary')
  @Roles(...ALL)
  summary(@CurrentPrincipal() p: Principal, @Query('mine') mine?: string) {
    return this.sales.pipelineSummary(p, mine === '1');
  }

  @Patch('opportunities/:id')
  @Roles(...SELLERS)
  update(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    const b = new Body(raw);
    return this.sales.updateOpportunity(p, id, {
      stage: b.optionalEnum('stage', STAGES),
      amount: b.optionalNumber('amount', 0, 1e13),
      expectedCloseOn: b.optionalDate('expectedCloseOn'),
      lostReason: b.optionalString('lostReason', 1000),
    });
  }
}
