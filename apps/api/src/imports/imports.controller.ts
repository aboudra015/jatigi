import { Controller, Get, HttpCode, Param, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Principal, Role, Roles } from '../auth/auth.types';
import { CurrentPrincipal } from '../auth/current-principal.decorator';
import { ImportsService, UploadedSibFile } from './imports.service';

@Controller('imports')
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  @Get('connectors')
  @Roles(Role.Admin)
  connectors() {
    return this.imports.listConnectors();
  }

  @Get()
  @Roles(Role.Admin, Role.Compliance)
  list(@CurrentPrincipal() principal: Principal) {
    return this.imports.list(principal);
  }

  /** Dépôt d'un fichier d'arrêté. 202 : accepté (traitement en file ou déjà terminé en mode inline). */
  @Post(':connector/:dataset')
  @HttpCode(202)
  @Roles(Role.Admin)
  @UseInterceptors(FileInterceptor('file'))
  submit(
    @CurrentPrincipal() principal: Principal,
    @Param('connector') connector: string,
    @Param('dataset') dataset: string,
    @UploadedFile() file?: UploadedSibFile,
  ) {
    return this.imports.submit(principal, connector, dataset, file);
  }

  @Get(':id')
  @Roles(Role.Admin, Role.Compliance)
  get(@CurrentPrincipal() principal: Principal, @Param('id') id: string) {
    return this.imports.get(principal, id);
  }
}
