using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Jatigi.Auth;
using Jatigi.Core;

namespace Jatigi.Messaging;

/// Envoi des campagnes par la passerelle configurée.
/// La boucle prend les messages en file par petits lots (verrouillés, sans doublon entre instances), respecte le débit
/// et la plage horaire sans envoi, revérifie le consentement au moment de l'envoi et réessaie les erreurs temporaires.
public sealed class MessagingService(AppConfig config, Db db, IMessageGateway gateway, ILogger<MessagingService> log)
{
    private const int MaxAttempts = 3;
    private readonly SemaphoreSlim running = new(1, 1);
    public IMessageGateway Gateway => gateway;

    /// Numéro au format E.164 (+223…), quel que soit ce que renvoie la passerelle.
    public static string E164(string v)
    {
        var digits = Regex.Replace(Regex.Replace(v, "^whatsapp:", ""), @"[^\d+]", "");
        return digits.StartsWith('+') ? digits : digits.StartsWith("00", StringComparison.Ordinal) ? $"+{digits[2..]}" : $"+{digits}";
    }

    /// Configuration visible par l'administrateur, avec les adresses à déclarer chez le fournisseur.
    public object Info(Principal p)
    {
        var m = config.Messaging;
        var basePath = m.PublicUrl is null ? null : $"{m.PublicUrl}/api/v1/messaging/{Uri.EscapeDataString(p.InstitutionCode)}";
        var token = gateway.Name == "twilio" ? "" : $"?token={m.WebhookToken ?? "MESSAGING_WEBHOOK_TOKEN"}";
        object? webhooks = basePath is not null && (gateway.Name == "twilio" || m.WebhookToken is not null)
            ? new Dictionary<string, object?> { ["status"] = $"{basePath}/status{token}", ["inbound"] = gateway.Inbound ? $"{basePath}/inbound{token}" : null }
            : null;
        return new Dictionary<string, object?>
        {
            ["provider"] = gateway.Name,
            ["label"] = gateway.Label,
            ["simulated"] = gateway.Simulated,
            ["channels"] = gateway.Channels,
            ["inbound"] = gateway.Inbound,
            ["ratePerSecond"] = m.RatePerSecond,
            ["quietHours"] = m.QuietHours is { } q ? new[] { q.Start, q.End } : null,
            ["timeZone"] = m.TimeZone,
            ["quietNow"] = Gateways.InQuietHours(m.QuietHours, m.TimeZone),
            ["webhooks"] = webhooks,
        };
    }

    /// Mise en file de tous les destinataires figés d'une campagne lancée.
    public async Task<object?> Start(Principal p, string campaignId)
    {
        if (!Ids.IsUuid(campaignId)) throw new NotFound("Campagne introuvable.");
        return await db.WithInstitution(p.InstitutionId, async t =>
        {
            var camp = await t.One("SELECT channel, status, send_status FROM campaigns WHERE id = $1 FOR UPDATE", campaignId) ?? throw new NotFound("Campagne introuvable.");
            if (camp.Str("status") != "READY") throw new Conflict("Lancez la campagne avant de l’envoyer.");
            if (camp["send_status"] is not null) throw new Conflict("L’envoi de cette campagne a déjà été déclenché.");
            if (!gateway.Channels.Contains(camp.Str("channel")))
                throw new Conflict($"La passerelle {gateway.Label} n’envoie pas ce canal. Utilisez le fichier pour l’envoi.");
            var queued = await t.Exec("UPDATE campaign_recipients SET status = 'QUEUED', updated_at = now() WHERE campaign_id = $1 AND status = 'PENDING'", campaignId);
            await t.Exec("UPDATE campaigns SET send_status = 'SENDING', provider = $2, send_started_at = now(), send_started_by = $3 WHERE id = $1",
                campaignId, gateway.Name, p.Username);
            await Audit.Record(t, p.InstitutionId, p.Username, "SEND", "campaign", campaignId, new { provider = gateway.Name, queued });
            return (object?)new { queued };
        });
    }

    /// Arrêt : les messages pas encore partis ne le seront pas.
    public async Task<object?> Cancel(Principal p, string campaignId)
    {
        if (!Ids.IsUuid(campaignId)) throw new NotFound("Campagne introuvable.");
        return await db.WithInstitution(p.InstitutionId, async t =>
        {
            var camp = await t.One("SELECT send_status FROM campaigns WHERE id = $1 FOR UPDATE", campaignId) ?? throw new NotFound("Campagne introuvable.");
            if (camp.StrOrNull("send_status") != "SENDING") throw new Conflict("Aucun envoi en cours pour cette campagne.");
            var skipped = await t.Exec("UPDATE campaign_recipients SET status = 'SKIPPED', error = 'Envoi arrêté', updated_at = now() WHERE campaign_id = $1 AND status = 'QUEUED'", campaignId);
            await t.Exec("UPDATE campaigns SET send_status = 'CANCELLED', send_finished_at = now() WHERE id = $1", campaignId);
            await Audit.Record(t, p.InstitutionId, p.Username, "CANCEL_SEND", "campaign", campaignId, new { skipped });
            return (object?)new { skipped };
        });
    }

    /// Suivi d'une campagne : décompte par statut et derniers échecs.
    public async Task<(Dictionary<string, object?> Counts, List<Row> Failures)> Progress(Tx t, string campaignId)
    {
        var counts = (await t.Query("SELECT status, count(*)::int AS n FROM campaign_recipients WHERE campaign_id = $1 GROUP BY status", campaignId))
            .ToDictionary(r => r.Str("status"), r => r["n"]);
        var failures = await t.Query("""
            SELECT r.address, r.error, CASE WHEN c.kind = 'COMPANY' THEN c.company_name ELSE concat_ws(' ', c.first_name, c.last_name) END AS customer_name, r.customer_id
            FROM campaign_recipients r JOIN customers c ON c.id = r.customer_id
            WHERE r.campaign_id = $1 AND r.status IN ('FAILED', 'SKIPPED') ORDER BY r.updated_at DESC LIMIT 50
            """, campaignId);
        return (counts, failures);
    }

    // ------------------------------------------------------------ Boucle d'envoi

    /// Un passage : accusés simulés, puis un lot par institution (sauf plage sans envoi), puis clôture des campagnes finies.
    public async Task Tick(DateTime? now = null)
    {
        if (!await running.WaitAsync(0)) return;
        try
        {
            var m = config.Messaging;
            var institutions = (await db.Query("SELECT id FROM institutions ORDER BY code")).Select(r => r.Str("id")).ToList();
            var quiet = Gateways.InQuietHours(m.QuietHours, m.TimeZone, now);
            foreach (var id in institutions)
            {
                if (gateway.Simulated) await SimulateReceipts(id);
                if (!quiet) await SendBatch(id, Math.Max(1, (int)Math.Round(m.RatePerSecond * 3)));
                await db.WithInstitution(id, t => t.Exec("""
                    UPDATE campaigns k SET send_status = 'DONE', send_finished_at = now() WHERE send_status = 'SENDING'
                      AND NOT EXISTS (SELECT 1 FROM campaign_recipients r WHERE r.campaign_id = k.id AND r.status IN ('QUEUED', 'SENDING'))
                    """));
            }
        }
        finally { running.Release(); }
    }

    private async Task SendBatch(string institutionId, int size)
    {
        // Prise du lot dans une transaction courte : consentement revérifié, lignes verrouillées puis marquées SENDING.
        var batch = await db.WithInstitution(institutionId, async t =>
        {
            await t.Exec("""
                UPDATE campaign_recipients r SET status = 'SKIPPED', error = 'Consentement retiré avant l’envoi', updated_at = now()
                FROM customers cu WHERE cu.id = r.customer_id AND r.status = 'QUEUED' AND NOT cu.marketing_opt_in
                """);
            return await t.Query("""
                UPDATE campaign_recipients r SET status = 'SENDING', attempts = r.attempts + 1, updated_at = now()
                FROM campaigns k
                WHERE k.id = r.campaign_id AND (r.campaign_id, r.customer_id) IN (
                  SELECT campaign_id, customer_id FROM campaign_recipients WHERE status = 'QUEUED'
                  ORDER BY updated_at LIMIT $1 FOR UPDATE SKIP LOCKED)
                RETURNING r.campaign_id, r.customer_id, r.address, r.message, r.attempts, k.channel
                """, size);
        });
        if (batch.Count == 0) return;
        var pause = TimeSpan.FromMilliseconds(1000 / config.Messaging.RatePerSecond);
        var code = (await db.Query("SELECT code FROM institutions WHERE id = $1", institutionId)).FirstOrDefault()?.Str("code");
        var basePath = config.Messaging.PublicUrl;
        var callback = basePath is not null && code is not null
            ? $"{basePath}/api/v1/messaging/{Uri.EscapeDataString(code)}/status{(gateway.Name == "twilio" ? "" : $"?token={config.Messaging.WebhookToken ?? ""}")}"
            : null;
        foreach (var r in batch)
        {
            string status;
            string? providerId = null, error = null;
            try
            {
                providerId = await gateway.Send(new OutboundMessage(E164(r.Str("address")), r.Str("message"), r.Str("channel"), callback));
                status = "SENT";
            }
            catch (Exception e)
            {
                var permanent = e is GatewayException g && g.Permanent;
                status = permanent || r.Int("attempts") >= MaxAttempts ? "FAILED" : "QUEUED";
                error = e.Message;
            }
            await db.WithInstitution(institutionId, t => t.Exec("""
                UPDATE campaign_recipients SET status = $3, provider_message_id = coalesce($4, provider_message_id), error = $5,
                  sent_at = CASE WHEN $3 = 'SENT' THEN now() ELSE sent_at END, updated_at = now()
                WHERE campaign_id = $1 AND customer_id = $2
                """, r["campaign_id"], r["customer_id"], status, providerId, error));
            await Task.Delay(pause);
        }
    }

    /// Simulation : tout message parti depuis plus de deux secondes est réputé remis.
    private Task SimulateReceipts(string institutionId) => db.WithInstitution(institutionId, t => t.Exec("""
        UPDATE campaign_recipients SET status = 'DELIVERED', delivered_at = now(), updated_at = now()
        WHERE status = 'SENT' AND provider_message_id LIKE 'sim-%' AND sent_at < now() - interval '2 seconds'
        """));

    /// Après un arrêt brutal, un message « en cours » a pu partir : on ne le renvoie pas, pour éviter un doublon.
    public async Task RecoverInterrupted()
    {
        foreach (var r in await db.Query("SELECT id FROM institutions"))
            await db.WithInstitution(r.Str("id"), t => t.Exec("""
                UPDATE campaign_recipients SET status = 'FAILED', error = 'Envoi interrompu (redémarrage) : non renvoyé pour éviter un doublon', updated_at = now()
                WHERE status = 'SENDING'
                """));
    }

    // ------------------------------------------------------------ Rappels des passerelles

    private async Task<string> InstitutionId(string code) =>
        (await db.Query("SELECT id FROM institutions WHERE code = $1", code)).FirstOrDefault()?.Str("id") ?? throw new NotFound("Institution inconnue.");

    /// Accusés de réception : un statut ne recule jamais (un « remis » n'est pas écrasé par un « envoyé » tardif).
    public async Task<int> HandleStatus(string code, WebhookRequest req)
    {
        var id = await InstitutionId(code);
        var n = 0;
        await db.WithInstitution(id, async t =>
        {
            foreach (var u in gateway.ParseStatus(req))
                n += await t.Exec("""
                    UPDATE campaign_recipients SET status = $2, error = coalesce($3, error),
                      delivered_at = CASE WHEN $2 = 'DELIVERED' THEN now() ELSE delivered_at END, updated_at = now()
                    WHERE provider_message_id = $1
                      AND (CASE status WHEN 'SENDING' THEN 0 WHEN 'SENT' THEN 1 ELSE 2 END) < (CASE $2 WHEN 'SENT' THEN 1 ELSE 2 END)
                    """, u.ProviderMessageId, u.Status, u.Error);
        });
        return n;
    }

    /// Réponses des clients : STOP, ARRET… retirent le consentement de tous les clients ayant ce numéro.
    public async Task<int> HandleInbound(string code, WebhookRequest req)
    {
        var id = await InstitutionId(code);
        var optedOut = 0;
        await db.WithInstitution(id, async t =>
        {
            foreach (var msg in gateway.ParseInbound(req))
            {
                var from = E164(msg.From);
                var stop = Gateways.IsOptOut(msg.Text);
                var customers = new List<string>();
                if (stop)
                {
                    var trimmed = msg.Text.Trim();
                    customers = (await t.Query("""
                        UPDATE customers SET marketing_opt_in = false, marketing_opt_in_at = now(), marketing_opt_in_by = $2, updated_at = now()
                        WHERE phone = $1 AND marketing_opt_in RETURNING id
                        """, from, $"réponse {trimmed[..Math.Min(20, trimmed.Length)]} ({gateway.Name})")).Select(r => r.Str("id")).ToList();
                    foreach (var cid in customers)
                        await Audit.Record(t, id, $"sms:{from}", "CONSENT_WITHDRAWN", "customer", cid, new { via = gateway.Name });
                    await t.Exec("""
                        UPDATE campaign_recipients r SET status = 'SKIPPED', error = 'Désinscrit par STOP', updated_at = now()
                        FROM customers cu WHERE cu.id = r.customer_id AND cu.phone = $1 AND r.status = 'QUEUED'
                        """, from);
                    optedOut += customers.Count;
                }
                await t.Exec("INSERT INTO inbound_messages (institution_id, provider, from_address, text, action, customers) VALUES ($1, $2, $3, $4, $5, $6)",
                    id, gateway.Name, from, msg.Text[..Math.Min(1000, msg.Text.Length)], stop ? "OPT_OUT" : "IGNORED", customers.Count);
            }
        });
        return optedOut;
    }
}

/// Boucle d'envoi en tâche de fond (désactivée par MESSAGING_WORKER=off).
public sealed class MessagingWorker(AppConfig config, MessagingService messaging, ILogger<MessagingWorker> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        if (!config.Messaging.Worker) return;
        try { await messaging.RecoverInterrupted(); }
        catch (Exception e) { log.LogError("Reprise impossible : {Message}", e.Message); }
        log.LogInformation("Passerelle : {Label}, {Rate} message(s)/s", messaging.Gateway.Label, config.Messaging.RatePerSecond);
        while (!stop.IsCancellationRequested)
        {
            try { await Task.Delay(3000, stop); }
            catch (TaskCanceledException) { return; }
            try { await messaging.Tick(); }
            catch (Exception e) { log.LogError("Boucle d'envoi : {Message}", e.Message); }
        }
    }
}

public static class MessagingRoutes
{
    public static void Map(RouteGroupBuilder api, AppConfig config, MessagingService messaging)
    {
        api.Get("/messaging", r => Task.FromResult<object?>(messaging.Info(r.P))).Roles(Role.Admin, Role.Compliance);
        api.Post("/campaigns/{id}/send", r => messaging.Start(r.P, r.Route("id"))).Roles(Role.Admin);
        api.Post("/campaigns/{id}/cancel-sending", r => messaging.Cancel(r.P, r.Route("id"))).Roles(Role.Admin);

        // Rappels des passerelles : pas de jeton utilisateur, authentifiés par signature (Twilio) ou secret dans l'URL.
        api.MapPost("/messaging/{institution}/status", async (HttpContext h, string institution) =>
        {
            var hook = await Verified(h);
            await messaging.HandleStatus(institution, hook);
            return Ack();
        }).Public();
        api.MapPost("/messaging/{institution}/inbound", async (HttpContext h, string institution) =>
        {
            var hook = await Verified(h);
            await messaging.HandleInbound(institution, hook);
            return Ack();
        }).Public();

        IResult Ack()
        {
            var (type, body) = messaging.Gateway.Ack();
            return Results.Text(body, type, statusCode: 200);
        }

        async Task<WebhookRequest> Verified(HttpContext h)
        {
            var req = h.Request;
            var baseUrl = config.Messaging.PublicUrl ?? $"{req.Headers["x-forwarded-proto"].FirstOrDefault() ?? req.Scheme}://{req.Host}";
            JsonObject body = [];
            if (req.HasFormContentType)
            {
                var form = await req.ReadFormAsync();
                foreach (var (k, v) in form) body[k] = v.ToString();
            }
            else if (req.HasJsonContentType())
            {
                try { body = await JsonNode.ParseAsync(req.Body) as JsonObject ?? []; }
                catch (System.Text.Json.JsonException) { throw new BadRequest("Corps JSON invalide."); }
            }
            var headers = req.Headers.ToDictionary(x => x.Key.ToLowerInvariant(), x => x.Value.ToString());
            var hook = new WebhookRequest(baseUrl + req.Path + req.QueryString, headers, body, req.Query["token"].FirstOrDefault());
            if (!messaging.Gateway.Verify(hook)) throw new Forbidden("Rappel non authentifié.");
            return hook;
        }
    }
}
