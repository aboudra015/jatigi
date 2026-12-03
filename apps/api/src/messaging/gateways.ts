import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { MessagingConfig } from '../config';

export type SendChannel = 'SMS' | 'WHATSAPP';

export interface OutboundMessage {
  to: string; // E.164, ex. +22376123456
  text: string;
  channel: SendChannel;
  /** Adresse où la passerelle envoie l'accusé de réception de ce message. */
  statusCallbackUrl?: string;
}

export interface StatusUpdate {
  providerMessageId: string;
  status: 'SENT' | 'DELIVERED' | 'FAILED';
  error?: string;
}

export interface InboundText {
  from: string; // E.164
  text: string;
}

/** Requête de rappel telle que reçue : l'URL complète sert à vérifier la signature Twilio. */
export interface WebhookRequest {
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
  token?: string;
}

/** Échec d'envoi. permanent : inutile de réessayer (numéro invalide, refus) ; sinon nouvel essai plus tard. */
export class GatewayError extends Error {
  constructor(message: string, readonly permanent: boolean) {
    super(message);
  }
}

export interface MessageGateway {
  readonly name: string;
  readonly label: string;
  readonly channels: SendChannel[];
  /** Vrai pour la simulation : aucun message ne part réellement. */
  readonly simulated: boolean;
  /** Vrai si la passerelle transmet les réponses des clients (désinscription par STOP). */
  readonly inbound: boolean;
  send(m: OutboundMessage): Promise<{ providerMessageId: string }>;
  verify(req: WebhookRequest): boolean;
  parseStatus(req: WebhookRequest): StatusUpdate[];
  parseInbound(req: WebhookRequest): InboundText[];
  /** Réponse attendue par la passerelle à un rappel. */
  ack(): { contentType: string; body: string };
}

const field = (body: unknown, name: string): string | undefined => {
  const v = (body as Record<string, unknown> | null)?.[name];
  return typeof v === 'string' ? v : undefined;
};

function sameSecret(expected: string | undefined, given: string | undefined): boolean {
  if (!expected || !given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Erreur HTTP d'une passerelle : 429 et 5xx sont temporaires, le reste est définitif. */
function httpError(provider: string, status: number, detail: string): GatewayError {
  return new GatewayError(`${provider} : HTTP ${status}${detail ? ` — ${detail}` : ''}`, !(status === 429 || status >= 500));
}

async function post(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, method: 'POST', signal: AbortSignal.timeout(15000) });
  } catch (e) {
    throw new GatewayError(`Passerelle injoignable : ${(e as Error).message}`, false);
  }
}

// ---------------------------------------------------------------- Simulation

/**
 * Aucun message ne part : la passerelle accepte tout, sauf les numéros finissant par 99 (refus définitif),
 * et l'accusé de réception est produit par la boucle d'envoi. Sert aux démonstrations et aux tests.
 */
export class SimulationGateway implements MessageGateway {
  readonly name = 'simulation';
  readonly label = 'Simulation (aucun envoi réel)';
  readonly channels: SendChannel[] = ['SMS', 'WHATSAPP'];
  readonly simulated = true;
  readonly inbound = true;
  constructor(private readonly token?: string) {}

  async send(m: OutboundMessage) {
    if (/99$/.test(m.to)) throw new GatewayError('Numéro inconnu du réseau (simulation)', true);
    return { providerMessageId: `sim-${randomUUID()}` };
  }
  verify(req: WebhookRequest) {
    return sameSecret(this.token, req.token);
  }
  parseStatus(req: WebhookRequest): StatusUpdate[] {
    const id = field(req.body, 'id');
    const status = field(req.body, 'status');
    if (!id || !['SENT', 'DELIVERED', 'FAILED'].includes(status ?? '')) return [];
    return [{ providerMessageId: id, status: status as StatusUpdate['status'], error: field(req.body, 'error') }];
  }
  parseInbound(req: WebhookRequest): InboundText[] {
    const from = field(req.body, 'from');
    const text = field(req.body, 'text');
    return from && text !== undefined ? [{ from, text }] : [];
  }
  ack() {
    return { contentType: 'application/json', body: '{"ok":true}' };
  }
}

// ---------------------------------------------------------------- Twilio (SMS et WhatsApp)

const TWILIO_STATUS: Record<string, StatusUpdate['status']> = {
  accepted: 'SENT', queued: 'SENT', sending: 'SENT', sent: 'SENT',
  delivered: 'DELIVERED', read: 'DELIVERED', undelivered: 'FAILED', failed: 'FAILED',
};

/** Signature Twilio : HMAC-SHA1 (base64) de l'URL suivie des paramètres triés (nom puis valeur). */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  return createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
}

export class TwilioGateway implements MessageGateway {
  readonly name = 'twilio';
  readonly label = 'Twilio';
  readonly simulated = false;
  readonly inbound = true;
  readonly channels: SendChannel[];
  constructor(private readonly cfg: NonNullable<MessagingConfig['twilio']>) {
    this.channels = [
      ...(cfg.smsFrom || cfg.messagingServiceSid ? (['SMS'] as const) : []),
      ...(cfg.whatsappFrom ? (['WHATSAPP'] as const) : []),
    ];
  }

  async send(m: OutboundMessage) {
    const form = new URLSearchParams({ Body: m.text });
    if (m.channel === 'WHATSAPP') {
      if (!this.cfg.whatsappFrom) throw new GatewayError('Aucun numéro WhatsApp Twilio configuré.', true);
      form.set('To', `whatsapp:${m.to}`);
      form.set('From', `whatsapp:${this.cfg.whatsappFrom}`);
    } else {
      form.set('To', m.to);
      if (this.cfg.messagingServiceSid) form.set('MessagingServiceSid', this.cfg.messagingServiceSid);
      else form.set('From', this.cfg.smsFrom as string);
    }
    if (m.statusCallbackUrl) form.set('StatusCallback', m.statusCallbackUrl);
    const res = await post(`https://api.twilio.com/2010-04-01/Accounts/${this.cfg.accountSid}/Messages.json`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.cfg.accountSid}:${this.cfg.authToken}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });
    const json = (await res.json().catch(() => ({}))) as { sid?: string; message?: string; code?: number };
    if (!res.ok) throw httpError('Twilio', res.status, [json.code, json.message].filter(Boolean).join(' '));
    if (!json.sid) throw new GatewayError('Twilio : réponse sans identifiant de message', false);
    return { providerMessageId: json.sid };
  }

  verify(req: WebhookRequest) {
    const given = req.headers['x-twilio-signature'];
    if (typeof given !== 'string') return false;
    const params = Object.fromEntries(Object.entries((req.body ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
    return sameSecret(twilioSignature(this.cfg.authToken, req.url, params), given);
  }

  parseStatus(req: WebhookRequest): StatusUpdate[] {
    const id = field(req.body, 'MessageSid');
    const status = TWILIO_STATUS[field(req.body, 'MessageStatus') ?? ''];
    if (!id || !status) return [];
    const code = field(req.body, 'ErrorCode');
    return [{ providerMessageId: id, status, error: status === 'FAILED' ? `Twilio ${code ?? ''}`.trim() : undefined }];
  }

  parseInbound(req: WebhookRequest): InboundText[] {
    const from = field(req.body, 'From')?.replace(/^whatsapp:/, '');
    const text = field(req.body, 'Body');
    return from && text !== undefined ? [{ from, text }] : [];
  }

  ack() {
    return { contentType: 'text/xml', body: '<?xml version="1.0" encoding="UTF-8"?><Response></Response>' };
  }
}

// ---------------------------------------------------------------- Orange SMS API (Afrique et Moyen-Orient, dont le Mali)

const ORANGE_STATUS: Record<string, StatusUpdate['status']> = {
  DeliveredToNetwork: 'SENT', MessageWaiting: 'SENT', DeliveredToTerminal: 'DELIVERED', DeliveryImpossible: 'FAILED',
};

/**
 * SMS sortants par l'API Orange (jeton OAuth client_credentials). Orange ne transmet pas les réponses des clients :
 * la désinscription passe par le chargé de clientèle. Format des accusés de réception à confirmer avec le contrat.
 */
export class OrangeGateway implements MessageGateway {
  readonly name = 'orange';
  readonly label = 'Orange SMS API';
  readonly channels: SendChannel[] = ['SMS'];
  readonly simulated = false;
  readonly inbound = false;
  private token?: { value: string; expiresAt: number };
  constructor(private readonly cfg: NonNullable<MessagingConfig['orange']>, private readonly webhookToken?: string) {}

  private async accessToken(force = false): Promise<string> {
    if (!force && this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const res = await post('https://api.orange.com/oauth/v3/token', {
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.cfg.clientId}:${this.cfg.clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: 'grant_type=client_credentials',
    });
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
    if (!res.ok || !json.access_token) throw httpError('Orange (jeton)', res.status, '');
    this.token = { value: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
    return this.token.value;
  }

  /** callbackData : notre propre référence, renvoyée telle quelle dans l'accusé de réception (norme OneAPI). */
  async send(m: OutboundMessage, retried = false, ref = randomUUID()): Promise<{ providerMessageId: string }> {
    const sender = `tel:+${this.cfg.senderNumber}`;
    const res = await post(`https://api.orange.com/smsmessaging/v1/outbound/${encodeURIComponent(sender)}/requests`, {
      headers: { Authorization: `Bearer ${await this.accessToken(retried)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        outboundSMSMessageRequest: {
          address: `tel:${m.to}`,
          senderAddress: sender,
          ...(this.cfg.senderName ? { senderName: this.cfg.senderName } : {}),
          outboundSMSTextMessage: { message: m.text },
          ...(m.statusCallbackUrl ? { receiptRequest: { notifyURL: m.statusCallbackUrl, callbackData: ref } } : {}),
        },
      }),
    });
    if (res.status === 401 && !retried) return this.send(m, true, ref);
    const json = (await res.json().catch(() => ({}))) as { message?: string; description?: string };
    if (!res.ok) throw httpError('Orange', res.status, json.description ?? json.message ?? '');
    return { providerMessageId: ref };
  }

  verify(req: WebhookRequest) {
    return sameSecret(this.webhookToken, req.token);
  }

  parseStatus(req: WebhookRequest): StatusUpdate[] {
    const n = (req.body as { deliveryInfoNotification?: { callbackData?: string; deliveryInfo?: { deliveryStatus?: string; address?: string } } })
      ?.deliveryInfoNotification;
    const id = n?.callbackData;
    const status = ORANGE_STATUS[n?.deliveryInfo?.deliveryStatus ?? ''];
    return id && status ? [{ providerMessageId: id, status, error: status === 'FAILED' ? 'Orange : remise impossible' : undefined }] : [];
  }

  parseInbound(): InboundText[] {
    return [];
  }

  ack() {
    return { contentType: 'application/json', body: '{}' };
  }
}

export function createGateway(cfg: MessagingConfig): MessageGateway {
  if (cfg.provider === 'twilio' && cfg.twilio) return new TwilioGateway(cfg.twilio);
  if (cfg.provider === 'orange' && cfg.orange) return new OrangeGateway(cfg.orange, cfg.webhookToken);
  return new SimulationGateway(cfg.webhookToken);
}

/** Mots de désinscription reconnus (sans accents, en majuscules), en français et en anglais. */
const OPT_OUT = new Set(['STOP', 'ARRET', 'STOP PUB', 'STOP SMS', 'DESABONNER', 'DESINSCRIPTION', 'UNSUBSCRIBE', 'STOPALL']);

export function isOptOut(text: string): boolean {
  const t = text.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
  return OPT_OUT.has(t);
}

/** Heure locale dans le fuseau donné, et vrai si elle tombe dans la plage sans envoi [début, fin[. */
export function inQuietHours(quiet: [number, number] | null, timeZone: string, now = new Date()): boolean {
  if (!quiet) return false;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone }).format(now));
  const [start, end] = quiet;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}
