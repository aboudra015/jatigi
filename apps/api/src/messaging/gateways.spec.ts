import { parseQuietHours } from '../config';
import { GatewayError, inQuietHours, isOptOut, OrangeGateway, TwilioGateway, twilioSignature } from './gateways';
import { e164 } from './messaging.service';

const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });
const reply = (status: number, body: object) => ({ ok: status < 300, status, json: async () => body });

describe('désinscription et plages horaires', () => {
  it('reconnaît STOP, ARRÊT et leurs variantes, pas les phrases', () => {
    for (const t of ['STOP', ' stop ', 'Arrêt', 'ARRET.', 'stop pub', 'Désabonner']) expect(isOptOut(t)).toBe(true);
    for (const t of ['Merci', 'stop pour aujourd’hui', 'Arrêtez de m’appeler le soir']) expect(isOptOut(t)).toBe(false);
  });

  it('applique une plage sans envoi qui passe minuit', () => {
    const at = (h: number) => new Date(Date.UTC(2026, 11, 2, h, 30));
    expect(inQuietHours([21, 8], 'Africa/Bamako', at(22))).toBe(true);
    expect(inQuietHours([21, 8], 'Africa/Bamako', at(7))).toBe(true);
    expect(inQuietHours([21, 8], 'Africa/Bamako', at(8))).toBe(false);
    expect(inQuietHours([12, 14], 'Africa/Bamako', at(13))).toBe(true);
    expect(inQuietHours(null, 'Africa/Bamako', at(3))).toBe(false);
    expect(parseQuietHours(undefined)).toEqual([21, 8]);
    expect(parseQuietHours('off')).toBeNull();
    expect(() => parseQuietHours('25-3')).toThrow();
  });

  it('normalise les numéros reçus', () => {
    expect(e164('whatsapp:+22376123456')).toBe('+22376123456');
    expect(e164('0022376123456')).toBe('+22376123456');
    expect(e164('22376123456')).toBe('+22376123456');
  });
});

describe('Twilio', () => {
  const gw = new TwilioGateway({ accountSid: 'AC1', authToken: 'secret', smsFrom: '+15550001111', whatsappFrom: '+15550002222' });

  it('envoie le SMS et le WhatsApp avec le bon expéditeur et l’adresse de rappel', async () => {
    const fetchMock = jest.fn().mockResolvedValue(reply(201, { sid: 'SM42' }));
    global.fetch = fetchMock as unknown as typeof fetch;
    await expect(gw.send({ to: '+22376123456', text: 'Bonjour', channel: 'WHATSAPP', statusCallbackUrl: 'https://x/status' })).resolves.toEqual({ providerMessageId: 'SM42' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json');
    const form = new URLSearchParams(init.body);
    expect([form.get('To'), form.get('From'), form.get('StatusCallback')]).toEqual(['whatsapp:+22376123456', 'whatsapp:+15550002222', 'https://x/status']);
  });

  it('distingue refus définitif et erreur temporaire', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce(reply(400, { code: 21211, message: 'Invalid To' })).mockResolvedValueOnce(reply(503, {})) as unknown as typeof fetch;
    await expect(gw.send({ to: '+1', text: 'x', channel: 'SMS' })).rejects.toMatchObject({ permanent: true, message: expect.stringContaining('21211') });
    await expect(gw.send({ to: '+1', text: 'x', channel: 'SMS' })).rejects.toMatchObject({ permanent: false });
  });

  it('vérifie la signature des rappels et lit statuts et réponses', () => {
    const body = { MessageSid: 'SM42', MessageStatus: 'undelivered', ErrorCode: '30003' };
    const url = 'https://jatigi.test/api/v1/messaging/BOA-ML/status';
    const sig = twilioSignature('secret', url, body);
    expect(gw.verify({ url, headers: { 'x-twilio-signature': sig }, body })).toBe(true);
    expect(gw.verify({ url, headers: { 'x-twilio-signature': sig }, body: { ...body, MessageStatus: 'delivered' } })).toBe(false);
    expect(gw.verify({ url, headers: {}, body })).toBe(false);
    expect(gw.parseStatus({ url, headers: {}, body })).toEqual([{ providerMessageId: 'SM42', status: 'FAILED', error: 'Twilio 30003' }]);
    expect(gw.parseInbound({ url, headers: {}, body: { From: 'whatsapp:+22376123456', Body: 'STOP' } })).toEqual([{ from: '+22376123456', text: 'STOP' }]);
  });
});

describe('Orange', () => {
  const gw = new OrangeGateway({ clientId: 'id', clientSecret: 'sec', senderNumber: '2230000', senderName: 'BOA Mali' }, 'jeton');

  it('obtient un jeton, envoie au format OneAPI et renouvelle le jeton refusé', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(reply(200, { access_token: 'T1', expires_in: 3600 }))
      .mockResolvedValueOnce(reply(401, {}))
      .mockResolvedValueOnce(reply(200, { access_token: 'T2', expires_in: 3600 }))
      .mockResolvedValueOnce(reply(201, { outboundSMSMessageRequest: {} }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { providerMessageId } = await gw.send({ to: '+22376123456', text: 'Bonjour', channel: 'SMS', statusCallbackUrl: 'https://x/status?token=jeton' });
    const [url, init] = fetchMock.mock.calls[3];
    expect(url).toBe('https://api.orange.com/smsmessaging/v1/outbound/tel%3A%2B2230000/requests');
    expect(init.headers.Authorization).toBe('Bearer T2');
    expect(JSON.parse(init.body)).toEqual({
      outboundSMSMessageRequest: {
        address: 'tel:+22376123456', senderAddress: 'tel:+2230000', senderName: 'BOA Mali',
        outboundSMSTextMessage: { message: 'Bonjour' },
        receiptRequest: { notifyURL: 'https://x/status?token=jeton', callbackData: providerMessageId },
      },
    });
    expect(gw.parseStatus({ url: '', headers: {}, body: { deliveryInfoNotification: { callbackData: providerMessageId, deliveryInfo: { deliveryStatus: 'DeliveredToTerminal' } } } }))
      .toEqual([{ providerMessageId, status: 'DELIVERED', error: undefined }]);
  });

  it('signale l’absence de réseau comme erreur temporaire', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNRESET')) as unknown as typeof fetch;
    const err = await new OrangeGateway({ clientId: 'a', clientSecret: 'b', senderNumber: '1' }).send({ to: '+1', text: 'x', channel: 'SMS' }).catch((e) => e);
    expect(err).toBeInstanceOf(GatewayError);
    expect(err.permanent).toBe(false);
  });
});
