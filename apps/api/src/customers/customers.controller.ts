import { BadRequestException, Controller, Get, Param, Query } from '@nestjs/common';
import { Principal, Role, Roles } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { CustomersService } from './customers.service';

@Controller('customers')
@Roles(Role.Agent, Role.Compliance, Role.Admin)
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  search(
    @CurrentPrincipal() principal: Principal,
    @Query('q') q?: string,
    @Query('page') page = '1',
    @Query('pageSize') pageSize = '20',
  ) {
    const p = Number(page);
    const s = Number(pageSize);
    if (!Number.isInteger(p) || p < 1) throw new BadRequestException('page doit être un entier ≥ 1.');
    if (!Number.isInteger(s) || s < 1 || s > 100) throw new BadRequestException('pageSize doit être entre 1 et 100.');
    return this.customers.search(principal, { q, page: p, pageSize: s });
  }

  @Get(':id')
  get(@CurrentPrincipal() principal: Principal, @Param('id') id: string) {
    return this.customers.get(principal, id);
  }
}
