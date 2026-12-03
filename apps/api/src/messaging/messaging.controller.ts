import { Controller, ForbiddenException, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Principal, Public, Role, Roles } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { APP_CONFIG, AppConfig } from '../config';
import { WebhookRequest } from './gateways';
import { MessagingService } from './messaging.service';

@Controller()
export class MessagingController {
  constructor(private readonly messaging: MessagingService, @Inject(APP_CONFIG) private readonly config: AppConfig) {}

  @Get('messaging')
  @Roles(Role.Admin, Role.Compliance)
  info(@CurrentPrincipal() p: Principal) {
    return this.messaging.info(p);
  }

  @Post('campaigns/:id/send')
  @Roles(Role.Admin)
  send(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.messaging.start(p, id);
  }

  @Post('campaigns/:id/cancel-sending')
  @Roles(Role.Admin)
  cancel(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.messaging.cancel(p, id);
  }

  // Rappels des passerelles : pas de jeton utilisateur, authentifiés par signature (Twilio) ou secret dans l'URL.
  @Public()
  @Post('messaging/:institution/status')
  @HttpCode(200)
  async status(@Param('institution') code: string, @Req() req: Request, @Res() res: Response) {
    const hook = this.verified(req);
    await this.messaging.handleStatus(code, hook);
    this.ack(res);
  }

  @Public()
  @Post('messaging/:institution/inbound')
  @HttpCode(200)
  async inbound(@Param('institution') code: string, @Req() req: Request, @Res() res: Response) {
    const hook = this.verified(req);
    await this.messaging.handleInbound(code, hook);
    this.ack(res);
  }

  private verified(req: Request): WebhookRequest {
    const base = this.config.messaging.publicUrl ?? `${req.headers['x-forwarded-proto'] ?? req.protocol}://${req.headers.host}`;
    const hook: WebhookRequest = {
      url: base + req.originalUrl,
      headers: req.headers,
      body: req.body,
      token: typeof req.query.token === 'string' ? req.query.token : undefined,
    };
    if (!this.messaging.gateway.verify(hook)) throw new ForbiddenException('Rappel non authentifié.');
    return hook;
  }

  private ack(res: Response) {
    const a = this.messaging.gateway.ack();
    res.status(200).type(a.contentType).send(a.body);
  }
}
