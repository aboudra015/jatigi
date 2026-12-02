import { BadRequestException, Body as RawBody, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Principal, Role, Roles } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { Body } from '../common/body';
import { ACTION_KINDS, COLLECTION_FILTERS, CollectionsService } from './collections.service';

const ACTORS = [Role.Agent, Role.Admin];
const READERS = [Role.Agent, Role.Compliance, Role.Admin];

@Controller('collections')
export class CollectionsController {
  constructor(private readonly collections: CollectionsService) {}

  @Get()
  @Roles(...READERS)
  list(
    @CurrentPrincipal() p: Principal,
    @Query('filter') filter = 'open',
    @Query('bucket') bucket?: string,
    @Query('mine') mine?: string,
    @Query('customerId') customerId?: string,
  ) {
    if (!COLLECTION_FILTERS.includes(filter as (typeof COLLECTION_FILTERS)[number])) {
      throw new BadRequestException(`filter doit valoir : ${COLLECTION_FILTERS.join(', ')}.`);
    }
    return this.collections.list(p, filter as (typeof COLLECTION_FILTERS)[number], { bucket, mine: mine === '1', customerId });
  }

  @Get('summary')
  @Roles(...READERS)
  summary(@CurrentPrincipal() p: Principal) {
    return this.collections.summary(p);
  }

  @Get(':id')
  @Roles(...READERS)
  get(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.collections.get(p, id);
  }

  @Post(':id/actions')
  @Roles(...ACTORS)
  act(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    const b = new Body(raw);
    return this.collections.act(p, id, {
      kind: b.enum('kind', ACTION_KINDS),
      text: b.optionalString('text', 2000),
      promiseAmount: b.optionalNumber('promiseAmount', 1, 1e13),
      promiseDate: b.optionalDate('promiseDate'),
    });
  }

  @Post(':id/escalate')
  @Roles(...ACTORS)
  escalate(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    return this.collections.escalate(p, id, new Body(raw).string('reason', 2000));
  }
}
