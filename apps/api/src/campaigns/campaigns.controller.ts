import { Body as RawBody, Controller, Get, Header, Param, Post, Put } from '@nestjs/common';
import { Principal, Role, Roles } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { Body } from '../common/body';
import { CampaignsService, CHANNELS, cleanFilters } from './campaigns.service';

@Controller()
export class CampaignsController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Post('campaigns/preview')
  @Roles(Role.Admin)
  preview(@CurrentPrincipal() p: Principal, @RawBody() raw: unknown) {
    const b = new Body(raw);
    return this.campaigns.preview(p, b.enum('channel', CHANNELS), cleanFilters((raw as Record<string, unknown>).filters));
  }

  @Post('campaigns')
  @Roles(Role.Admin)
  create(@CurrentPrincipal() p: Principal, @RawBody() raw: unknown) {
    const b = new Body(raw);
    return this.campaigns.create(p, {
      name: b.string('name', 120),
      channel: b.enum('channel', CHANNELS),
      message: b.string('message', 5000),
      filters: cleanFilters((raw as Record<string, unknown>).filters),
    });
  }

  @Get('campaigns')
  @Roles(Role.Admin, Role.Compliance)
  list(@CurrentPrincipal() p: Principal) {
    return this.campaigns.list(p);
  }

  @Get('campaigns/:id')
  @Roles(Role.Admin, Role.Compliance)
  get(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.campaigns.get(p, id);
  }

  @Post('campaigns/:id/launch')
  @Roles(Role.Admin)
  launch(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.campaigns.launch(p, id);
  }

  @Get('campaigns/:id/recipients.csv')
  @Roles(Role.Admin)
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="destinataires.csv"')
  recipients(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.campaigns.recipientsCsv(p, id);
  }

  @Put('customers/:id/marketing-consent')
  @Roles(Role.Agent, Role.Admin)
  consent(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    return this.campaigns.setConsent(p, id, new Body(raw).boolean('optIn'));
  }
}
