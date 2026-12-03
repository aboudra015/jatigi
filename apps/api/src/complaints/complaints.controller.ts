import { BadRequestException, Body as RawBody, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import { Principal, Role, Roles } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { Body } from '../common/body';
import { CATEGORIES, CHANNELS, ComplaintsService, FILTERS, OUTCOMES } from './complaints.service';

const ALL = [Role.Agent, Role.Compliance, Role.Admin];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

@Controller('complaints')
export class ComplaintsController {
  constructor(private readonly complaints: ComplaintsService) {}

  @Post()
  @Roles(...ALL)
  create(@CurrentPrincipal() p: Principal, @RawBody() raw: unknown) {
    const b = new Body(raw);
    return this.complaints.create(p, {
      customerId: b.string('customerId', 64),
      channel: b.enum('channel', CHANNELS),
      category: b.enum('category', CATEGORIES),
      subject: b.string('subject', 200),
      description: b.string('description', 4000),
    });
  }

  @Get()
  @Roles(...ALL)
  list(@CurrentPrincipal() p: Principal, @Query('filter') filter = 'open', @Query('customerId') customerId?: string) {
    if (!FILTERS.includes(filter as (typeof FILTERS)[number])) throw new BadRequestException(`filter doit valoir : ${FILTERS.join(', ')}.`);
    return this.complaints.list(p, filter as (typeof FILTERS)[number], customerId);
  }

  /** Export pour le reporting réglementaire et le suivi interne. */
  @Get('export.csv')
  @Roles(Role.Compliance, Role.Admin)
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="reclamations.csv"')
  export(@CurrentPrincipal() p: Principal, @Query('from') from?: string, @Query('to') to?: string) {
    if (!from || !to || !DATE.test(from) || !DATE.test(to) || from > to) {
      throw new BadRequestException('Indiquez une période valide : from et to au format AAAA-MM-JJ.');
    }
    return this.complaints.exportCsv(p, from, to);
  }

  @Get(':id')
  @Roles(...ALL)
  get(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.complaints.get(p, id);
  }

  @Post(':id/acknowledge')
  @Roles(...ALL)
  acknowledge(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.complaints.acknowledge(p, id);
  }

  @Post(':id/assign')
  @Roles(...ALL)
  assign(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    return this.complaints.assign(p, id, new Body(raw).string('assignee', 120));
  }

  @Post(':id/notes')
  @Roles(...ALL)
  note(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    return this.complaints.note(p, id, new Body(raw).string('text', 4000));
  }

  @Post(':id/close')
  @Roles(...ALL)
  close(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    const b = new Body(raw);
    return this.complaints.close(p, id, b.enum('outcome', OUTCOMES), b.string('resolution', 4000));
  }
}
