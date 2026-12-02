import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { Principal } from '../auth/auth.types';
import { DbService } from '../db/db.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CUSTOMER_COLUMNS = `id, external_ref, kind, first_name, last_name, company_name, birth_date::text AS birth_date,
  phone, email, branch_code, segment, kyc_status, risk_level, pep, kyc_reviewed_at,
  kyc_next_review_on::text AS kyc_next_review_on, source_updated_at, updated_at`;

export interface CustomerSearch {
  q?: string;
  page: number;
  pageSize: number;
}

@Injectable()
export class CustomersService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  /** Recherche par nom, raison sociale, téléphone ou référence SIB. La RLS limite à l'institution de l'utilisateur. */
  async search(principal: Principal, { q, page, pageSize }: CustomerSearch) {
    return this.db.withInstitution(principal.institutionId, async (c) => {
      const params: unknown[] = [];
      let where = '';
      if (q?.trim()) {
        params.push(`%${q.trim().toLowerCase()}%`);
        where = `WHERE (lower(coalesce(last_name, '') || ' ' || coalesce(first_name, '') || ' ' || coalesce(company_name, ''))
                   LIKE $1 OR phone LIKE $1 OR lower(external_ref) LIKE $1)`;
      }
      const total = Number((await c.query(`SELECT count(*) FROM customers ${where}`, params)).rows[0].count);
      params.push(pageSize, (page - 1) * pageSize);
      const rows = (
        await c.query(
          `SELECT ${CUSTOMER_COLUMNS} FROM customers ${where}
           ORDER BY lower(coalesce(last_name, company_name)), lower(first_name), id
           LIMIT $${params.length - 1} OFFSET $${params.length}`,
          params,
        )
      ).rows;
      return { total, page, pageSize, items: rows };
    });
  }

  /** Fiche client avec ses comptes. Chaque consultation est tracée dans le journal d'audit. */
  async get(principal: Principal, id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Client introuvable.');
    return this.db.withInstitution(principal.institutionId, async (c) => {
      const customer = (await c.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = $1`, [id])).rows[0];
      if (!customer) throw new NotFoundException('Client introuvable.');
      const accounts = (
        await c.query(
          `SELECT id, external_ref, product_code, currency, balance::text AS balance, status, opened_at::text AS opened_at
           FROM accounts WHERE customer_id = $1 ORDER BY opened_at NULLS LAST, external_ref`,
          [id],
        )
      ).rows;
      await this.audit.record(c, {
        institutionId: principal.institutionId,
        actor: principal.username,
        action: 'VIEW',
        entity: 'customer',
        entityId: id,
      });
      return { ...customer, accounts };
    });
  }
}
