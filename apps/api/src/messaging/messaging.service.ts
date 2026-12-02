import { ConflictException, Inject, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { Principal } from '../auth/auth.types';
import { UUID } from '../common/body';
import { APP_CONFIG, AppConfig } from '../config';
import { DbService } from '../db/db.service';
import { createGateway, GatewayError, inQuietHours, isOptOut, MessageGateway, SendChannel, StatusUpdate, WebhookRequest } from './gateways';

const MAX_ATTEMPTS = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Numéro au format E.164 (+223…), quel que soit ce que renvoie la passerelle. */
export function e164(v: string): string {
  const digits = v.replace(/^whatsapp:/, '').replace(/[^\d+]/g, '');
  return digits.startsWith('+') ? digits : digits.startsWith('00') ? `+${digits.slice(2)}` : `+${digits}`;
}

/**
 * Envoi des campagnes par la passerelle configurée.
 * La boucle prend les messages en file par petits lots (verrouillés, sans doublon entre instances), respecte le débit
 * et la plage horaire sans envoi, vérifie le consentement au moment de l'envoi et réessaie les erreurs temporaires.
 */
@Injectable()
export class MessagingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Messagerie');
  readonly gateway: MessageGateway;
  private timer?: NodeJS.Timeout;
  private running = false;
  private stopped = false;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {
    this.gateway = createGateway(config.messaging);
  }

  async onModuleInit() {
    if (this.config.messaging.worker === 'off') return;
    await this.recoverInterrupted().catch((e) => this.logger.error(`Reprise impossible : ${(e as Error).message}`));
    this.logger.log(`Passerelle : ${this.gateway.label}, ${this.config.messaging.ratePerSecond} message(s)/s`);
    const loop = async () => {
      if (this.stopped) return;
      await this.tick().catch((e) => this.logger.error(`Boucle d'envoi : ${(e as Error).message}`));
      if (!this.stopped) this.timer = setTimeout(loop, 3000);
    };
    this.timer = setTimeout(loop, 3000);
  }

  onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** Configuration visible par l'administrateur, avec les adresses à déclarer chez le fournisseur. */
  info(p: Principal) {
    const m = this.config.messaging;
    const base = m.publicUrl ? `${m.publicUrl}/api/v1/messaging/${encodeURIComponent(p.institutionCode)}` : null;
    const token = this.gateway.name === 'twilio' ? '' : `?token=${m.webhookToken ?? 'MESSAGING_WEBHOOK_TOKEN'}`;
    return {
      provider: this.gateway.name,
      label: this.gateway.label,
      simulated: this.gateway.simulated,
      channels: this.gateway.channels,
      inbound: this.gateway.inbound,
      ratePerSecond: m.ratePerSecond,
      quietHours: m.quietHours,
      timeZone: m.timeZone,
      quietNow: inQuietHours(m.quietHours, m.timeZone),
      webhooks: base && (this.gateway.name === 'twilio' || m.webhookToken)
        ? { status: `${base}/status${token}`, inbound: this.gateway.inbound ? `${base}/inbound${token}` : null }
        : null,
    };
  }

  /** Mise en file de tous les destinataires figés d'une campagne lancée. */
  async start(p: Principal, campaignId: string) {
    if (!UUID.test(campaignId)) throw new NotFoundException('Campagne introuvable.');
    return this.db.withInstitution(p.institutionId, async (c) => {
      const camp = (await c.query('SELECT channel, status, send_status FROM campaigns WHERE id = $1 FOR UPDATE', [campaignId])).rows[0];
      if (!camp) throw new NotFoundException('Campagne introuvable.');
      if (camp.status !== 'READY') throw new ConflictException('Lancez la campagne avant de l’envoyer.');
      if (camp.send_status) throw new ConflictException('L’envoi de cette campagne a déjà été déclenché.');
      if (!this.gateway.channels.includes(camp.channel as SendChannel)) {
        throw new ConflictException(`La passerelle ${this.gateway.label} n’envoie pas ce canal. Utilisez le fichier pour l’envoi.`);
      }
      const queued = (await c.query(
        `UPDATE campaign_recipients SET status = 'QUEUED', updated_at = now() WHERE campaign_id = $1 AND status = 'PENDING'`, [campaignId],
      )).rowCount;
      await c.query(
        `UPDATE campaigns SET send_status = 'SENDING', provider = $2, send_started_at = now(), send_started_by = $3 WHERE id = $1`,
        [campaignId, this.gateway.name, p.username],
      );
      await this.audit.record(c, { institutionId: p.institutionId, actor: p.username, action: 'SEND', entity: 'campaign', entityId: campaignId, details: { provider: this.gateway.name, queued } });
      return { queued };
    });
  }

  /** Arrêt : les messages pas encore partis ne le seront pas. */
  async cancel(p: Principal, campaignId: string) {
    if (!UUID.test(campaignId)) throw new NotFoundException('Campagne introuvable.');
    return this.db.withInstitution(p.institutionId, async (c) => {
      const camp = (await c.query('SELECT send_status FROM campaigns WHERE id = $1 FOR UPDATE', [campaignId])).rows[0];
      if (!camp) throw new NotFoundException('Campagne introuvable.');
      if (camp.send_status !== 'SENDING') throw new ConflictException('Aucun envoi en cours pour cette campagne.');
      const skipped = (await c.query(
        `UPDATE campaign_recipients SET status = 'SKIPPED', error = 'Envoi arrêté', updated_at = now() WHERE campaign_id = $1 AND status = 'QUEUED'`,
        [campaignId],
      )).rowCount;
      await c.query(`UPDATE campaigns SET send_status = 'CANCELLED', send_finished_at = now() WHERE id = $1`, [campaignId]);
      await this.audit.record(c, { institutionId: p.institutionId, actor: p.username, action: 'CANCEL_SEND', entity: 'campaign', entityId: campaignId, details: { skipped } });
      return { skipped };
    });
  }

  /** Suivi d'une campagne : décompte par statut et derniers échecs. */
  async progress(c: PoolClient, campaignId: string) {
    const counts = Object.fromEntries(
      (await c.query('SELECT status, count(*)::int AS n FROM campaign_recipients WHERE campaign_id = $1 GROUP BY status', [campaignId])).rows.map((r) => [r.status, r.n]),
    );
    const failures = (await c.query(
      `SELECT r.address, r.error, ${"CASE WHEN c.kind = 'COMPANY' THEN c.company_name ELSE concat_ws(' ', c.first_name, c.last_name) END"} AS customer_name, r.customer_id
       FROM campaign_recipients r JOIN customers c ON c.id = r.customer_id
       WHERE r.campaign_id = $1 AND r.status IN ('FAILED', 'SKIPPED') ORDER BY r.updated_at DESC LIMIT 50`,
      [campaignId],
    )).rows;
    return { counts, failures };
  }

  // ------------------------------------------------------------ Boucle d'envoi

  /** Un passage : accusés simulés, puis un lot par institution (sauf plage sans envoi), puis clôture des campagnes finies. */
  async tick(now = new Date()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const m = this.config.messaging;
      const institutions = (await this.db.query<{ id: string }>('SELECT id FROM institutions ORDER BY code')).map((r) => r.id);
      const quiet = inQuietHours(m.quietHours, m.timeZone, now);
      for (const id of institutions) {
        if (this.gateway.simulated) await this.simulateReceipts(id);
        if (!quiet) await this.sendBatch(id, Math.max(1, Math.round(m.ratePerSecond * 3)));
        await this.db.withInstitution(id, (c) => c.query(
          `UPDATE campaigns k SET send_status = 'DONE', send_finished_at = now() WHERE send_status = 'SENDING'
             AND NOT EXISTS (SELECT 1 FROM campaign_recipients r WHERE r.campaign_id = k.id AND r.status IN ('QUEUED', 'SENDING'))`,
        ));
      }
    } finally {
      this.running = false;
    }
  }

  private async sendBatch(institutionId: string, size: number) {
    // Prise du lot dans une transaction courte : consentement revérifié, lignes verrouillées puis marquées SENDING.
    const batch = await this.db.withInstitution(institutionId, async (c) => {
      await c.query(
        `UPDATE campaign_recipients r SET status = 'SKIPPED', error = 'Consentement retiré avant l’envoi', updated_at = now()
         FROM customers cu WHERE cu.id = r.customer_id AND r.status = 'QUEUED' AND NOT cu.marketing_opt_in`,
      );
      return (await c.query(
        `UPDATE campaign_recipients r SET status = 'SENDING', attempts = r.attempts + 1, updated_at = now()
         FROM campaigns k
         WHERE k.id = r.campaign_id AND (r.campaign_id, r.customer_id) IN (
           SELECT campaign_id, customer_id FROM campaign_recipients WHERE status = 'QUEUED'
           ORDER BY updated_at LIMIT $1 FOR UPDATE SKIP LOCKED)
         RETURNING r.campaign_id, r.customer_id, r.address, r.message, r.attempts, k.channel`,
        [size],
      )).rows as { campaign_id: string; customer_id: string; address: string; message: string; attempts: number; channel: SendChannel }[];
    });
    if (!batch.length) return;
    const pause = 1000 / this.config.messaging.ratePerSecond;
    const code = (await this.db.query<{ code: string }>('SELECT code FROM institutions WHERE id = $1', [institutionId]))[0]?.code;
    const base = this.config.messaging.publicUrl;
    const callback = base && code
      ? `${base}/api/v1/messaging/${encodeURIComponent(code)}/status${this.gateway.name === 'twilio' ? '' : `?token=${this.config.messaging.webhookToken ?? ''}`}`
      : undefined;
    for (const r of batch) {
      let set: { status: string; id?: string; error?: string };
      try {
        const res = await this.gateway.send({ to: e164(r.address), text: r.message, channel: r.channel, statusCallbackUrl: callback });
        set = { status: 'SENT', id: res.providerMessageId };
      } catch (e) {
        const err = e instanceof GatewayError ? e : new GatewayError((e as Error).message, false);
        set = { status: err.permanent || r.attempts >= MAX_ATTEMPTS ? 'FAILED' : 'QUEUED', error: err.message };
      }
      await this.db.withInstitution(institutionId, (c) => c.query(
        `UPDATE campaign_recipients SET status = $3, provider_message_id = coalesce($4, provider_message_id), error = $5,
           sent_at = CASE WHEN $3 = 'SENT' THEN now() ELSE sent_at END, updated_at = now()
         WHERE campaign_id = $1 AND customer_id = $2`,
        [r.campaign_id, r.customer_id, set.status, set.id ?? null, set.error ?? null],
      ));
      await sleep(pause);
    }
  }

  /** Simulation : tout message parti depuis plus de deux secondes est réputé remis. */
  private async simulateReceipts(institutionId: string) {
    await this.db.withInstitution(institutionId, (c) => c.query(
      `UPDATE campaign_recipients SET status = 'DELIVERED', delivered_at = now(), updated_at = now()
       WHERE status = 'SENT' AND provider_message_id LIKE 'sim-%' AND sent_at < now() - interval '2 seconds'`,
    ));
  }

  /** Après un arrêt brutal, un message « en cours » a pu partir : on ne le renvoie pas, pour éviter un doublon. */
  private async recoverInterrupted() {
    for (const { id } of await this.db.query<{ id: string }>('SELECT id FROM institutions')) {
      await this.db.withInstitution(id, (c) => c.query(
        `UPDATE campaign_recipients SET status = 'FAILED', error = 'Envoi interrompu (redémarrage) : non renvoyé pour éviter un doublon', updated_at = now()
         WHERE status = 'SENDING'`,
      ));
    }
  }

  // ------------------------------------------------------------ Rappels des passerelles

  private async institutionId(code: string): Promise<string> {
    const row = (await this.db.query<{ id: string }>('SELECT id FROM institutions WHERE code = $1', [code]))[0];
    if (!row) throw new NotFoundException('Institution inconnue.');
    return row.id;
  }

  /** Accusés de réception : un statut ne recule jamais (un « remis » n'est pas écrasé par un « envoyé » tardif). */
  async handleStatus(code: string, req: WebhookRequest): Promise<number> {
    const id = await this.institutionId(code);
    const updates: StatusUpdate[] = this.gateway.parseStatus(req);
    let n = 0;
    await this.db.withInstitution(id, async (c) => {
      for (const u of updates) {
        n += (await c.query(
          `UPDATE campaign_recipients SET status = $2, error = coalesce($3, error),
             delivered_at = CASE WHEN $2 = 'DELIVERED' THEN now() ELSE delivered_at END, updated_at = now()
           WHERE provider_message_id = $1
             AND (CASE status WHEN 'SENDING' THEN 0 WHEN 'SENT' THEN 1 ELSE 2 END) < (CASE $2 WHEN 'SENT' THEN 1 ELSE 2 END)`,
          [u.providerMessageId, u.status, u.error ?? null],
        )).rowCount ?? 0;
      }
    });
    return n;
  }

  /** Réponses des clients : STOP, ARRET… retirent le consentement de tous les clients ayant ce numéro. */
  async handleInbound(code: string, req: WebhookRequest): Promise<{ optedOut: number }> {
    const id = await this.institutionId(code);
    let optedOut = 0;
    await this.db.withInstitution(id, async (c) => {
      for (const msg of this.gateway.parseInbound(req)) {
        const from = e164(msg.from);
        const stop = isOptOut(msg.text);
        let customers: string[] = [];
        if (stop) {
          customers = (await c.query(
            `UPDATE customers SET marketing_opt_in = false, marketing_opt_in_at = now(), marketing_opt_in_by = $2, updated_at = now()
             WHERE phone = $1 AND marketing_opt_in RETURNING id`,
            [from, `réponse ${msg.text.trim().slice(0, 20)} (${this.gateway.name})`],
          )).rows.map((r) => r.id);
          for (const cid of customers) {
            await this.audit.record(c, { institutionId: id, actor: `sms:${from}`, action: 'CONSENT_WITHDRAWN', entity: 'customer', entityId: cid, details: { via: this.gateway.name } });
          }
          await c.query(
            `UPDATE campaign_recipients r SET status = 'SKIPPED', error = 'Désinscrit par STOP', updated_at = now()
             FROM customers cu WHERE cu.id = r.customer_id AND cu.phone = $1 AND r.status = 'QUEUED'`,
            [from],
          );
          optedOut += customers.length;
        }
        await c.query(
          'INSERT INTO inbound_messages (institution_id, provider, from_address, text, action, customers) VALUES ($1, $2, $3, $4, $5, $6)',
          [id, this.gateway.name, from, msg.text.slice(0, 1000), stop ? 'OPT_OUT' : 'IGNORED', customers.length],
        );
      }
    });
    return { optedOut };
  }
}
