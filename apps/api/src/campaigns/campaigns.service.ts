import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { Principal } from '../auth/auth.types';
import { UUID } from '../common/body';
import { DbService } from '../db/db.service';
import { MessagingService } from '../messaging/messaging.service';

export const CHANNELS = ['SMS', 'WHATSAPP', 'EMAIL'] as const;
export type Channel = (typeof CHANNELS)[number];

export interface CampaignFilters {
  segments?: string[];
  branches?: string[];
  kind?: 'PERSON' | 'COMPANY';
  productCodes?: string[];
}

/** Longueur maximale d'un message selon le canal (SMS : 3 segments de 153 caractères). */
export const MAX_LENGTH: Record<Channel, number> = { SMS: 459, WHATSAPP: 1000, EMAIL: 5000 };

/** Contrôle et nettoyage des filtres de ciblage reçus de l'interface. */
export function cleanFilters(raw: unknown): CampaignFilters {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('« filters » doit être un objet.');
  const r = raw as Record<string, unknown>;
  const list = (name: string) => {
    const v = r[name];
    if (v === undefined || v === null) return undefined;
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || x.length > 40)) {
      throw new BadRequestException(`« filters.${name} » doit être une liste de codes.`);
    }
    const codes = [...new Set((v as string[]).map((x) => x.trim().toUpperCase()).filter(Boolean))];
    return codes.length ? codes : undefined;
  };
  const kind = r.kind;
  if (kind !== undefined && kind !== null && kind !== 'PERSON' && kind !== 'COMPANY') throw new BadRequestException('« filters.kind » doit valoir PERSON ou COMPANY.');
  return { segments: list('segments'), branches: list('branches'), productCodes: list('productCodes'), kind: (kind ?? undefined) as CampaignFilters['kind'] };
}

/** Message personnalisé : {prenom} et {nom} sont remplacés pour chaque client. */
export function personalize(template: string, c: { first_name: string | null; last_name: string | null; company_name: string | null }): string {
  return template
    .replace(/\{prenom\}/g, c.first_name ?? c.company_name ?? '')
    .replace(/\{nom\}/g, c.last_name ?? c.company_name ?? '');
}

/**
 * Ciblage : uniquement les clients qui ont donné leur consentement (opt-in) et qui ont
 * une adresse pour le canal choisi (téléphone pour SMS et WhatsApp, e-mail sinon).
 */
function targetQuery(channel: Channel, f: CampaignFilters, requireConsent = true): { where: string; params: unknown[] } {
  const params: unknown[] = [];
  const where = [channel === 'EMAIL' ? 'c.email IS NOT NULL' : 'c.phone IS NOT NULL'];
  if (requireConsent) where.push('c.marketing_opt_in');
  if (f.segments) { params.push(f.segments); where.push(`upper(c.segment) = ANY($${params.length})`); }
  if (f.branches) { params.push(f.branches); where.push(`upper(c.branch_code) = ANY($${params.length})`); }
  if (f.kind) { params.push(f.kind); where.push(`c.kind = $${params.length}`); }
  if (f.productCodes) {
    params.push(f.productCodes);
    where.push(`EXISTS (SELECT 1 FROM accounts a WHERE a.customer_id = c.id AND a.status = 'OPEN' AND upper(a.product_code) = ANY($${params.length}))`);
  }
  return { where: where.join(' AND '), params };
}

@Injectable()
export class CampaignsService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly messaging: MessagingService) {}

  /** Nombre de clients touchés et ceux exclus faute de consentement, avant de créer la campagne. */
  async preview(p: Principal, channel: Channel, filters: CampaignFilters) {
    return this.db.withInstitution(p.institutionId, async (c) => {
      const { where, params } = targetQuery(channel, filters);
      const reached = Number((await c.query(`SELECT count(*) FROM customers c WHERE ${where}`, params)).rows[0].count);
      const any = targetQuery(channel, filters, false);
      const all = Number((await c.query(`SELECT count(*) FROM customers c WHERE ${any.where}`, any.params)).rows[0].count);
      return { reached, excludedNoConsent: all - reached };
    });
  }

  async create(p: Principal, input: { name: string; channel: Channel; message: string; filters: CampaignFilters }) {
    if (input.message.length > MAX_LENGTH[input.channel]) {
      throw new BadRequestException(`Message trop long pour ce canal : ${MAX_LENGTH[input.channel]} caractères au plus.`);
    }
    return this.db.withInstitution(p.institutionId, async (c) => {
      const id = (
        await c.query(
          `INSERT INTO campaigns (institution_id, name, channel, message, filters, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [p.institutionId, input.name, input.channel, input.message, JSON.stringify(input.filters), p.username],
        )
      ).rows[0].id;
      return this.load(c, id);
    });
  }

  async list(p: Principal) {
    return this.db.withInstitution(p.institutionId, async (c) =>
      (await c.query(
        `SELECT k.id, k.name, k.channel, k.status, k.recipients_count, k.created_by, k.created_at, k.launched_at, k.send_status, k.provider,
                (SELECT count(*)::int FROM campaign_recipients r WHERE r.campaign_id = k.id AND r.status = 'DELIVERED') AS delivered,
                (SELECT count(*)::int FROM campaign_recipients r WHERE r.campaign_id = k.id AND r.status IN ('SENT', 'DELIVERED')) AS sent,
                (SELECT count(*)::int FROM campaign_recipients r WHERE r.campaign_id = k.id AND r.status = 'FAILED') AS failed
         FROM campaigns k ORDER BY k.created_at DESC LIMIT 200`,
      )).rows,
    );
  }

  get(p: Principal, id: string) {
    return this.db.withInstitution(p.institutionId, (c) => this.load(c, id));
  }

  /** Lancement : la liste des destinataires et leurs messages sont figés, puis exportés vers le prestataire d'envoi. */
  async launch(p: Principal, id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Campagne introuvable.');
    return this.db.withInstitution(p.institutionId, async (c) => {
      const camp = (await c.query('SELECT channel, message, filters, status FROM campaigns WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!camp) throw new NotFoundException('Campagne introuvable.');
      if (camp.status !== 'DRAFT') throw new ConflictException('Cette campagne est déjà lancée.');
      const { where, params } = targetQuery(camp.channel, camp.filters);
      const targets = (
        await c.query(
          `SELECT c.id, c.first_name, c.last_name, c.company_name, ${camp.channel === 'EMAIL' ? 'c.email' : 'c.phone'} AS address
           FROM customers c WHERE ${where}`,
          params,
        )
      ).rows;
      if (!targets.length) throw new ConflictException('Aucun client consentant ne correspond à ce ciblage.');
      for (const t of targets) {
        await c.query(
          'INSERT INTO campaign_recipients (institution_id, campaign_id, customer_id, address, message) VALUES ($1, $2, $3, $4, $5)',
          [p.institutionId, id, t.id, t.address, personalize(camp.message, t)],
        );
      }
      await c.query(
        `UPDATE campaigns SET status = 'READY', recipients_count = $2, launched_at = now(), launched_by = $3 WHERE id = $1`,
        [id, targets.length, p.username],
      );
      await this.audit.record(c, { institutionId: p.institutionId, actor: p.username, action: 'LAUNCH', entity: 'campaign', entityId: id, details: { recipients: targets.length } });
      return this.load(c, id);
    });
  }

  /** Fichier pour le prestataire d'envoi (passerelle SMS, WhatsApp Business, routeur e-mail). */
  async recipientsCsv(p: Principal, id: string): Promise<string> {
    if (!UUID.test(id)) throw new NotFoundException('Campagne introuvable.');
    return this.db.withInstitution(p.institutionId, async (c) => {
      const camp = (await c.query('SELECT status FROM campaigns WHERE id = $1', [id])).rows[0];
      if (!camp) throw new NotFoundException('Campagne introuvable.');
      if (camp.status !== 'READY') throw new ConflictException('Lancez la campagne avant d’exporter ses destinataires.');
      const rows = (await c.query('SELECT address, message FROM campaign_recipients WHERE campaign_id = $1 ORDER BY address', [id])).rows;
      const cell = (v: string) => (/[;"\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
      await this.audit.record(c, { institutionId: p.institutionId, actor: p.username, action: 'EXPORT', entity: 'campaign', entityId: id });
      return '﻿' + ['destinataire;message', ...rows.map((r) => `${cell(r.address)};${cell(r.message)}`)].join('\r\n') + '\r\n';
    });
  }

  /** Consentement aux messages commerciaux, recueilli par le chargé et tracé. */
  async setConsent(p: Principal, customerId: string, optIn: boolean) {
    if (!UUID.test(customerId)) throw new NotFoundException('Client introuvable.');
    return this.db.withInstitution(p.institutionId, async (c) => {
      const row = (
        await c.query(
          `UPDATE customers SET marketing_opt_in = $2, marketing_opt_in_at = now(), marketing_opt_in_by = $3, updated_at = now()
           WHERE id = $1 RETURNING id, marketing_opt_in, marketing_opt_in_at, marketing_opt_in_by`,
          [customerId, optIn, p.username],
        )
      ).rows[0];
      if (!row) throw new NotFoundException('Client introuvable.');
      await this.audit.record(c, { institutionId: p.institutionId, actor: p.username, action: optIn ? 'CONSENT_GIVEN' : 'CONSENT_WITHDRAWN', entity: 'customer', entityId: customerId });
      return row;
    });
  }

  private async load(c: PoolClient, id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Campagne introuvable.');
    const row = (await c.query('SELECT * FROM campaigns WHERE id = $1', [id])).rows[0];
    if (!row) throw new NotFoundException('Campagne introuvable.');
    delete row.institution_id;
    return { ...row, ...(await this.messaging.progress(c, id)) };
  }
}
