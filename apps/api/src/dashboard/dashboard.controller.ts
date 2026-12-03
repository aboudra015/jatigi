import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { Principal, Role, Roles } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { DashboardService } from './dashboard.service';

@Controller('dashboard')
@Roles(Role.Admin, Role.Compliance)
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  overview(@CurrentPrincipal() p: Principal, @Query('branch') branch?: string) {
    if (branch !== undefined && (branch.length === 0 || branch.length > 40)) throw new BadRequestException('Code agence invalide.');
    return this.dashboard.overview(p, branch);
  }

  @Get('branches')
  branches(@CurrentPrincipal() p: Principal) {
    return this.dashboard.branchCodes(p);
  }
}
