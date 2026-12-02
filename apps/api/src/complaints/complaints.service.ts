import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { Principal } from '../auth/auth.types';
import { UUID } from '../common/body';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';

export const CHANNELS = ['AGENCY', 'PHONE', 'EMAIL', 'WHATSAPP', 'MAIL', 'OTHER'] as const;
export const CATEGORIES = ['FEES', 'TRANSACTION', 'CREDIT', 'CARD', 'MOBILE', 'SERVICE', 'OTHER'] as const;
export const OUTCOMES = ['RESOLVED', 'REJECTED'] as const;
export const FILTERS = ['open', 'overdue', 'closed', 'all'] as const;

export interface NewComplaint {
  customerId: string;
  channel: (typeof CHANNELS)[number];
  category: (typeof CATEGORIES)[number];
  subject: string;
  description: string;
}

const LABELS = {
  channel: { AGENCY: 'Agence', PHONE: 'Téléphone', EMAIL: 'E-mail', WHATSAPP: 'WhatsApp', MAIL: 'Courrier', OTHER: 'Autre' },
  category: { FEES: 'Frais et commissions', TRANSACTION: 'Opération', CREDIT: 'Crédit', CARD: 'Carte', MOBILE: 'Banque mobile', SERVICE: 'Accueil et service', OTHER: 'Autre' },
  status: { NEW: 'Reçue', ACKNOWLEDGED: 'Accusé envoyé', RESOLVED: 'Résolue', REJECTED: 'Non fondée' },
} as const;

/** Colonnes d'une réclamation, avec le nom du client et les retards calculés à la volée. */
const SELECT = `
  SELECT r.id, r.reference, r.customer_id, r.channel, r.category, r.subject, r.description, r.status, r.assigned_to,
         r.received_at, r.ack_due_at, r.response_due_at, r.acknowledged_at, r.closed_at, r.resolution, r.created_by,
         c.external_ref AS customer_ref,
         CASE WHEN c.kind = 'COMPANY' THEN c.company_name ELSE concat_ws(' ', c.first_name, c.last_name) END AS customer_name,
         (r.status = 'NEW' AND now() > r.ack_due_at) AS ack_overdue,
         (r.status IN ('NEW', 'ACKNOWLEDGED') AND now() > r.response_due_at) AS response_overdue
  FROM complaints r JOIN customers c ON c.id = r.customer_id`;

@Injectable()
export class ComplaintsService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly settings: SettingsService) {}

  async create(principal: Principal, input: NewComplaint) {
    if (!UUID.test(input.customerId)) throw new BadRequestException('Client inconnu.');
    return this.db.withInstitution(principal.institutionId, async (c) => {
      if (!(await c.query('SELECT 1 FROM customers WHERE id = $1', [input.customerId])).rowCount) {
        throw new BadRequestException('Client inconnu.');
      }
      const s = await this.settings.get(c);
      const id = (
        await c.query(
          `INSERT INTO complaints (institution_id, reference, customer_id, channel, category, subject, description,
             ack_due_at, response_due_at, created_by)
           VALUES ($1, 'REC-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('complaint_number_seq')::text, 6, '0'),
             $2, $3, $4, $5, $6, now() + make_interval(days => $7), now() + make_interval(days => $8), $9)
           RETURNING id`,
          [principal.institutionId, input.customerId, input.channel, input.category, input.subject, input.description,
            s.complaint_ack_days, s.complaint_response_days, principal.username],
        )
      ).rows[0].id;
      await this.event(c, principal, id, 'CREATED', null);
      await this.audit.record(c, { institutionId: principal.institutionId, actor: principal.username, action: 'CREATE', entity: 'complaint', entityId: id });
      return this.load(c, id);
    });
  }

  async list(principal: Principal, filter: (typeof FILTERS)[number], customerId?: string) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter === 'open') where.push(`r.status IN ('NEW', 'ACKNOWLEDGED')`);
    if (filter === 'closed') where.push(`r.status IN ('RESOLVED', 'REJECTED')`);
    if (filter === 'overdue') {
      where.push(`((r.status = 'NEW' AND now() > r.ack_due_at) OR (r.status IN ('NEW', 'ACKNOWLEDGED') AND now() > r.response_due_at))`);
    }
    if (customerId) {
      if (!UUID.test(customerId)) return [];
      params.push(customerId);
      where.push(`r.customer_id = $${params.length}`);
    }
    return this.db.withInstitution(principal.institutionId, async (c) =>
      (await c.query(
        `${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
         ORDER BY (r.status IN ('NEW', 'ACKNOWLEDGED')) DESC, r.response_due_at, r.received_at DESC LIMIT 500`,
        params,
      )).rows,
    );
  }

  async get(principal: Principal, id: string) {
    return this.db.withInstitution(principal.institutionId, (c) => this.load(c, id));
  }

  async acknowledge(principal: Principal, id: string) {
    return this.transition(principal, id, ['NEW'], async (c) => {
      await c.query(`UPDATE complaints SET status = 'ACKNOWLEDGED', acknowledged_at = now() WHERE id = $1`, [id]);
      await this.event(c, principal, id, 'ACKNOWLEDGED', null);
    });
  }

  async assign(principal: Principal, id: string, assignee: string) {
    return this.transition(principal, id, ['NEW', 'ACKNOWLEDGED'], async (c) => {
      await c.query('UPDATE complaints SET assigned_to = $2 WHERE id = $1', [id, assignee]);
      await this.event(c, principal, id, 'ASSIGNED', assignee);
    });
  }

  async note(principal: Principal, id: string, text: string) {
    return this.transition(principal, id, ['NEW', 'ACKNOWLEDGED', 'RESOLVED', 'REJECTED'], (c) => this.event(c, principal, id, 'NOTE', text));
  }

  /** Clôture : une réclamation close sans accusé préalable est réputée accusée à la clôture. */
  async close(principal: Principal, id: string, outcome: (typeof OUTCOMES)[number], resolution: string) {
    return this.transition(principal, id, ['NEW', 'ACKNOWLEDGED'], async (c) => {
      await c.query(
        `UPDATE complaints SET status = $2, resolution = $3, closed_at = now(), acknowledged_at = coalesce(acknowledged_at, now())
         WHERE id = $1`,
        [id, outcome, resolution],
      );
      await this.event(c, principal, id, outcome, resolution);
      await this.audit.record(c, { institutionId: principal.institutionId, actor: principal.username, action: outcome, entity: 'complaint', entityId: id });
    });
  }

  /** Synthèse et export CSV (séparateur « ; », UTF-8 avec BOM pour Excel) sur une période de réception. */
  async exportCsv(principal: Principal, from: string, to: string): Promise<string> {
    const rows = await this.db.withInstitution(principal.institutionId, async (c) =>
      (await c.query(`${SELECT} WHERE r.received_at >= $1::date AND r.received_at < $2::date + 1 ORDER BY r.received_at`, [from, to])).rows,
    );
    const day = (d: Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : '');
    const yesNo = (ok: boolean | null) => (ok === null ? '' : ok ? 'oui' : 'non');
    const cell = (v: unknown) => {
      const s = String(v ?? '');
      return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['Référence', 'Reçue le', 'Client', 'N° client', 'Canal', 'Catégorie', 'Objet', 'Statut',
      'Accusé le', 'Accusé dans le délai', 'Clôturée le', 'Réponse dans le délai', 'Durée (jours)'];
    const lines = rows.map((r) => {
      const ackOk = r.acknowledged_at ? new Date(r.acknowledged_at) <= new Date(r.ack_due_at) : r.ack_overdue ? false : null;
      const respOk = r.closed_at ? new Date(r.closed_at) <= new Date(r.response_due_at) : r.response_overdue ? false : null;
      const days = r.closed_at ? Math.ceil((+new Date(r.closed_at) - +new Date(r.received_at)) / 864e5) : '';
      return [r.reference, day(r.received_at), r.customer_name, r.customer_ref,
        LABELS.channel[r.channel as keyof typeof LABELS.channel], LABELS.category[r.category as keyof typeof LABELS.category],
        r.subject, LABELS.status[r.status as keyof typeof LABELS.status], day(r.acknowledged_at), yesNo(ackOk),
        day(r.closed_at), yesNo(respOk), days].map(cell).join(';');
    });
    return '﻿' + [header.join(';'), ...lines].join('\r\n') + '\r\n';
  }

  private async transition(principal: Principal, id: string, allowed: string[], fn: (c: PoolClient) => Promise<unknown>) {
    if (!UUID.test(id)) throw new NotFoundException('Réclamation introuvable.');
    return this.db.withInstitution(principal.institutionId, async (c) => {
      const row = (await c.query('SELECT status FROM complaints WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!row) throw new NotFoundException('Réclamation introuvable.');
      if (!allowed.includes(row.status)) {
        throw new ConflictException(`Action impossible : la réclamation est au statut « ${LABELS.status[row.status as keyof typeof LABELS.status]} ».`);
      }
      await fn(c);
      return this.load(c, id);
    });
  }

  private async load(c: PoolClient, id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Réclamation introuvable.');
    const complaint = (await c.query(`${SELECT} WHERE r.id = $1`, [id])).rows[0];
    if (!complaint) throw new NotFoundException('Réclamation introuvable.');
    const events = (await c.query('SELECT kind, text, actor, at FROM complaint_events WHERE complaint_id = $1 ORDER BY at, id', [id])).rows;
    return { ...complaint, events };
  }

  private async event(c: PoolClient, principal: Principal, id: string, kind: string, text: string | null) {
    await c.query('INSERT INTO complaint_events (institution_id, complaint_id, kind, text, actor) VALUES ($1, $2, $3, $4, $5)', [
      principal.institutionId, id, kind, text, principal.username,
    ]);
  }
}
