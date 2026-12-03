import { SetMetadata } from '@nestjs/common';

/** Rôles Jatigi, définis comme rôles de realm dans Keycloak. */
export const Role = {
  Admin: 'jatigi-admin',
  Agent: 'charge-clientele',
  Compliance: 'conformite',
  Credit: 'analyste-credit',
  Claims: 'gestionnaire-sinistres',
} as const;
export type RoleName = (typeof Role)[keyof typeof Role];

export interface Principal {
  userId: string;
  username: string;
  institutionId: string;
  institutionCode: string;
  roles: string[];
}

export const IS_PUBLIC = 'jatigi:public';
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const ROLES = 'jatigi:roles';
/** L'utilisateur doit avoir au moins un des rôles listés. */
export const Roles = (...roles: RoleName[]) => SetMetadata(ROLES, roles);

declare module 'express' {
  interface Request {
    principal?: Principal;
  }
}
