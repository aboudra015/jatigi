import { BadRequestException, Body as RawBody, Controller, Get, Param, Post, Query, Res } from '@nestjs/common';
import { Response } from 'express';
import { Principal, Role, Roles } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { Body } from '../common/body';
import { LOAN_PRODUCTS } from './credit-rules';
import { CreditService, LOAN_FILTERS } from './credit.service';

const PREPARERS = [Role.Agent, Role.Admin];
const READERS = [Role.Agent, Role.Credit, Role.Compliance, Role.Admin];

@Controller('loan-applications')
export class CreditController {
  constructor(private readonly credit: CreditService) {}

  @Post()
  @Roles(...PREPARERS)
  create(@CurrentPrincipal() p: Principal, @RawBody() raw: unknown) {
    const b = new Body(raw);
    const durationMonths = b.optionalNumber('durationMonths', 1, 360);
    const amount = b.optionalNumber('amount', 1, 1e13);
    if (durationMonths === null || !Number.isInteger(durationMonths)) throw new BadRequestException('« durationMonths » est obligatoire (nombre entier de mois).');
    if (amount === null) throw new BadRequestException('« amount » est obligatoire.');
    return this.credit.create(p, {
      customerId: b.string('customerId', 64),
      opportunityId: b.optionalString('opportunityId', 64),
      product: b.enum('product', LOAN_PRODUCTS),
      amount,
      durationMonths,
      annualRatePct: b.optionalNumber('annualRatePct', 0, 100),
      purpose: b.string('purpose', 2000),
      monthlyIncome: b.optionalNumber('monthlyIncome', 0, 1e13),
      existingMonthlyDebt: b.optionalNumber('existingMonthlyDebt', 0, 1e13) ?? 0,
    });
  }

  @Get()
  @Roles(...READERS)
  list(@CurrentPrincipal() p: Principal, @Query('filter') filter = 'open', @Query('customerId') customerId?: string) {
    if (!LOAN_FILTERS.includes(filter as (typeof LOAN_FILTERS)[number])) throw new BadRequestException(`filter doit valoir : ${LOAN_FILTERS.join(', ')}.`);
    return this.credit.list(p, filter as (typeof LOAN_FILTERS)[number], customerId);
  }

  /** Crédits accordés à mettre en place dans le SIB (fichier « ; », UTF-8). */
  @Post('sib-export')
  @Roles(Role.Admin)
  async export(@CurrentPrincipal() p: Principal, @Res() res: Response) {
    const { count, csv } = await this.credit.exportToSib(p);
    res
      .status(200)
      .set({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="credits_accordes_${new Date().toISOString().slice(0, 10)}.csv"`,
        'X-Jatigi-Count': String(count),
      })
      .send(csv);
  }

  @Get(':id')
  @Roles(...READERS)
  get(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.credit.get(p, id);
  }

  @Post(':id/bic-consent')
  @Roles(...PREPARERS)
  consent(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.credit.recordBicConsent(p, id);
  }

  @Post(':id/documents/:kind/received')
  @Roles(...PREPARERS, Role.Credit)
  receive(@CurrentPrincipal() p: Principal, @Param('id') id: string, @Param('kind') kind: string) {
    return this.credit.receiveDocument(p, id, kind);
  }

  @Post(':id/submit')
  @Roles(...PREPARERS)
  submit(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.credit.submit(p, id);
  }

  @Post(':id/review')
  @Roles(Role.Credit)
  review(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.credit.startReview(p, id);
  }

  @Post(':id/decision')
  @Roles(Role.Credit)
  decide(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    const b = new Body(raw);
    return this.credit.decide(p, id, b.enum('decision', ['APPROVED', 'REJECTED'] as const), b.string('note', 4000));
  }

  @Post(':id/withdraw')
  @Roles(...PREPARERS)
  withdraw(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RawBody() raw: unknown) {
    return this.credit.withdraw(p, id, new Body(raw).string('reason', 1000));
  }
}
