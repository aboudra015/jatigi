using System.Globalization;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Jatigi.Core;

namespace Jatigi.Messaging;

public sealed record OutboundMessage(string To, string Text, string Channel, string? StatusCallbackUrl = null);
public sealed record StatusUpdate(string ProviderMessageId, string Status, string? Error = null);
public sealed record InboundText(string From, string Text);

/// Requête de rappel telle que reçue : l'URL complète sert à vérifier la signature Twilio.
public sealed record WebhookRequest(string Url, IDictionary<string, string> Headers, JsonObject Body, string? Token);

/// Échec d'envoi. Permanent : inutile de réessayer (numéro invalide, refus) ; sinon nouvel essai plus tard.
public sealed class GatewayException(string message, bool permanent) : Exception(message)
{
    public bool Permanent { get; } = permanent;
}

public interface IMessageGateway
{
    string Name { get; }
    string Label { get; }
    string[] Channels { get; }
    /// Vrai pour la simulation : aucun message ne part réellement.
    bool Simulated { get; }
    /// Vrai si la passerelle transmet les réponses des clients (désinscription par STOP).
    bool Inbound { get; }
    Task<string> Send(OutboundMessage m);
    bool Verify(WebhookRequest req);
    IReadOnlyList<StatusUpdate> ParseStatus(WebhookRequest req);
    IReadOnlyList<InboundText> ParseInbound(WebhookRequest req);
    (string ContentType, string Body) Ack();
}

public static class GatewayTools
{
    public static string? Field(JsonObject body, string name) =>
        body[name] is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;

    public static bool SameSecret(string? expected, string? given)
    {
        if (string.IsNullOrEmpty(expected) || string.IsNullOrEmpty(given)) return false;
        var a = Encoding.UTF8.GetBytes(expected);
        var b = Encoding.UTF8.GetBytes(given);
        return a.Length == b.Length && CryptographicOperations.FixedTimeEquals(a, b);
    }

    /// Erreur HTTP d'une passerelle : 429 et 5xx sont temporaires, le reste est définitif.
    public static GatewayException HttpError(string provider, int status, string detail) =>
        new($"{provider} : HTTP {status}{(detail.Length > 0 ? $" — {detail}" : "")}", !(status == 429 || status >= 500));

    public static async Task<HttpResponseMessage> Post(HttpClient http, string url, HttpContent content, AuthenticationHeaderValue auth)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, url) { Content = content };
        req.Headers.Authorization = auth;
        req.Headers.Accept.ParseAdd("application/json");
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            return await http.SendAsync(req, cts.Token);
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException)
        {
            throw new GatewayException($"Passerelle injoignable : {e.Message}", false);
        }
    }

    public static async Task<JsonObject> ReadJson(HttpResponseMessage res)
    {
        try { return JsonNode.Parse(await res.Content.ReadAsStringAsync()) as JsonObject ?? []; }
        catch (JsonException) { return []; }
    }

    public static string Basic(string user, string password) => Convert.ToBase64String(Encoding.UTF8.GetBytes($"{user}:{password}"));
}

/// Aucun message ne part : tout est accepté sauf les numéros finissant par 99 (refus définitif) ;
/// l'accusé de réception est produit par la boucle d'envoi. Sert aux démonstrations et aux tests.
public sealed class SimulationGateway(string? token) : IMessageGateway
{
    public string Name => "simulation";
    public string Label => "Simulation (aucun envoi réel)";
    public string[] Channels => ["SMS", "WHATSAPP"];
    public bool Simulated => true;
    public bool Inbound => true;

    public Task<string> Send(OutboundMessage m) =>
        m.To.EndsWith("99", StringComparison.Ordinal)
            ? throw new GatewayException("Numéro inconnu du réseau (simulation)", true)
            : Task.FromResult($"sim-{Guid.NewGuid()}");

    public bool Verify(WebhookRequest req) => GatewayTools.SameSecret(token, req.Token);

    public IReadOnlyList<StatusUpdate> ParseStatus(WebhookRequest req)
    {
        var id = GatewayTools.Field(req.Body, "id");
        var status = GatewayTools.Field(req.Body, "status");
        if (id is null || status is not ("SENT" or "DELIVERED" or "FAILED")) return [];
        return [new StatusUpdate(id, status, GatewayTools.Field(req.Body, "error"))];
    }

    public IReadOnlyList<InboundText> ParseInbound(WebhookRequest req)
    {
        var from = GatewayTools.Field(req.Body, "from");
        var text = GatewayTools.Field(req.Body, "text");
        return from is not null && text is not null ? [new InboundText(from, text)] : [];
    }

    public (string, string) Ack() => ("application/json", "{\"ok\":true}");
}

/// Twilio : SMS et WhatsApp, rappels signés.
public sealed class TwilioGateway(TwilioConfig cfg, HttpClient http) : IMessageGateway
{
    private static readonly Dictionary<string, string> StatusMap = new()
    {
        ["accepted"] = "SENT", ["queued"] = "SENT", ["sending"] = "SENT", ["sent"] = "SENT",
        ["delivered"] = "DELIVERED", ["read"] = "DELIVERED", ["undelivered"] = "FAILED", ["failed"] = "FAILED",
    };

    public string Name => "twilio";
    public string Label => "Twilio";
    public bool Simulated => false;
    public bool Inbound => true;
    public string[] Channels =>
        [.. (cfg.SmsFrom is not null || cfg.MessagingServiceSid is not null ? ["SMS"] : Array.Empty<string>()),
         .. (cfg.WhatsappFrom is not null ? ["WHATSAPP"] : Array.Empty<string>())];

    /// Signature Twilio : HMAC-SHA1 (base64) de l'URL suivie des paramètres triés (nom puis valeur).
    public static string Signature(string authToken, string url, IDictionary<string, string> parameters)
    {
        var data = url + string.Concat(parameters.Keys.OrderBy(k => k, StringComparer.Ordinal).Select(k => k + parameters[k]));
        return Convert.ToBase64String(HMACSHA1.HashData(Encoding.UTF8.GetBytes(authToken), Encoding.UTF8.GetBytes(data)));
    }

    public async Task<string> Send(OutboundMessage m)
    {
        var form = new List<KeyValuePair<string, string>> { new("Body", m.Text) };
        if (m.Channel == "WHATSAPP")
        {
            if (cfg.WhatsappFrom is null) throw new GatewayException("Aucun numéro WhatsApp Twilio configuré.", true);
            form.Add(new("To", $"whatsapp:{m.To}"));
            form.Add(new("From", $"whatsapp:{cfg.WhatsappFrom}"));
        }
        else
        {
            form.Add(new("To", m.To));
            form.Add(cfg.MessagingServiceSid is not null ? new("MessagingServiceSid", cfg.MessagingServiceSid) : new("From", cfg.SmsFrom!));
        }
        if (m.StatusCallbackUrl is not null) form.Add(new("StatusCallback", m.StatusCallbackUrl));
        using var res = await GatewayTools.Post(http, $"https://api.twilio.com/2010-04-01/Accounts/{cfg.AccountSid}/Messages.json",
            new FormUrlEncodedContent(form), new AuthenticationHeaderValue("Basic", GatewayTools.Basic(cfg.AccountSid, cfg.AuthToken)));
        var json = await GatewayTools.ReadJson(res);
        if (!res.IsSuccessStatusCode)
        {
            var detail = string.Join(" ", new[] { json["code"]?.ToString(), json["message"]?.ToString() }.Where(s => !string.IsNullOrEmpty(s)));
            throw GatewayTools.HttpError("Twilio", (int)res.StatusCode, detail);
        }
        return GatewayTools.Field(json, "sid") ?? throw new GatewayException("Twilio : réponse sans identifiant de message", false);
    }

    public bool Verify(WebhookRequest req)
    {
        if (!req.Headers.TryGetValue("x-twilio-signature", out var given)) return false;
        var parameters = req.Body.ToDictionary(kv => kv.Key, kv => kv.Value?.ToString() ?? "");
        return GatewayTools.SameSecret(Signature(cfg.AuthToken, req.Url, parameters), given);
    }

    public IReadOnlyList<StatusUpdate> ParseStatus(WebhookRequest req)
    {
        var id = GatewayTools.Field(req.Body, "MessageSid");
        if (id is null || !StatusMap.TryGetValue(GatewayTools.Field(req.Body, "MessageStatus") ?? "", out var status)) return [];
        var code = GatewayTools.Field(req.Body, "ErrorCode");
        return [new StatusUpdate(id, status, status == "FAILED" ? $"Twilio {code ?? ""}".Trim() : null)];
    }

    public IReadOnlyList<InboundText> ParseInbound(WebhookRequest req)
    {
        var from = GatewayTools.Field(req.Body, "From");
        var text = GatewayTools.Field(req.Body, "Body");
        return from is not null && text is not null ? [new InboundText(Regex.Replace(from, "^whatsapp:", ""), text)] : [];
    }

    public (string, string) Ack() => ("text/xml", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response></Response>");
}

/// SMS sortants par l'API Orange (jeton OAuth client_credentials). Orange ne transmet pas les réponses des clients :
/// la désinscription passe par la fiche client. Format des accusés de réception à confirmer avec le contrat.
public sealed class OrangeGateway(OrangeConfig cfg, string? webhookToken, HttpClient http) : IMessageGateway
{
    private static readonly Dictionary<string, string> StatusMap = new()
    {
        ["DeliveredToNetwork"] = "SENT", ["MessageWaiting"] = "SENT", ["DeliveredToTerminal"] = "DELIVERED", ["DeliveryImpossible"] = "FAILED",
    };
    private (string Value, DateTime ExpiresAt)? token;

    public string Name => "orange";
    public string Label => "Orange SMS API";
    public string[] Channels => ["SMS"];
    public bool Simulated => false;
    public bool Inbound => false;

    private async Task<string> AccessToken(bool force)
    {
        if (!force && token is { } t && t.ExpiresAt > DateTime.UtcNow.AddMinutes(1)) return t.Value;
        using var res = await GatewayTools.Post(http, "https://api.orange.com/oauth/v3/token",
            new FormUrlEncodedContent([new("grant_type", "client_credentials")]),
            new AuthenticationHeaderValue("Basic", GatewayTools.Basic(cfg.ClientId, cfg.ClientSecret)));
        var json = await GatewayTools.ReadJson(res);
        var access = GatewayTools.Field(json, "access_token");
        if (!res.IsSuccessStatusCode || access is null) throw GatewayTools.HttpError("Orange (jeton)", (int)res.StatusCode, "");
        var expiresIn = json["expires_in"] is JsonValue v && v.TryGetValue<double>(out var s) ? s : 3600;
        token = (access, DateTime.UtcNow.AddSeconds(expiresIn));
        return access;
    }

    /// callbackData : notre propre référence, renvoyée telle quelle dans l'accusé de réception (norme OneAPI).
    public async Task<string> Send(OutboundMessage m) => await Send(m, false, Guid.NewGuid().ToString());

    private async Task<string> Send(OutboundMessage m, bool retried, string reference)
    {
        var sender = $"tel:+{cfg.SenderNumber}";
        var request = new JsonObject
        {
            ["address"] = $"tel:{m.To}",
            ["senderAddress"] = sender,
        };
        if (cfg.SenderName is not null) request["senderName"] = cfg.SenderName;
        request["outboundSMSTextMessage"] = new JsonObject { ["message"] = m.Text };
        if (m.StatusCallbackUrl is not null) request["receiptRequest"] = new JsonObject { ["notifyURL"] = m.StatusCallbackUrl, ["callbackData"] = reference };
        var body = new JsonObject { ["outboundSMSMessageRequest"] = request };
        using var res = await GatewayTools.Post(http, $"https://api.orange.com/smsmessaging/v1/outbound/{Uri.EscapeDataString(sender)}/requests",
            new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json"),
            new AuthenticationHeaderValue("Bearer", await AccessToken(retried)));
        if ((int)res.StatusCode == 401 && !retried) return await Send(m, true, reference);
        var json = await GatewayTools.ReadJson(res);
        if (!res.IsSuccessStatusCode)
            throw GatewayTools.HttpError("Orange", (int)res.StatusCode, GatewayTools.Field(json, "description") ?? GatewayTools.Field(json, "message") ?? "");
        return reference;
    }

    public bool Verify(WebhookRequest req) => GatewayTools.SameSecret(webhookToken, req.Token);

    public IReadOnlyList<StatusUpdate> ParseStatus(WebhookRequest req)
    {
        var n = req.Body["deliveryInfoNotification"] as JsonObject;
        var id = n is null ? null : GatewayTools.Field(n, "callbackData");
        var delivery = n?["deliveryInfo"] as JsonObject;
        var raw = delivery is null ? null : GatewayTools.Field(delivery, "deliveryStatus");
        if (id is null || raw is null || !StatusMap.TryGetValue(raw, out var status)) return [];
        return [new StatusUpdate(id, status, status == "FAILED" ? "Orange : remise impossible" : null)];
    }

    public IReadOnlyList<InboundText> ParseInbound(WebhookRequest req) => [];

    public (string, string) Ack() => ("application/json", "{}");
}

public static class Gateways
{
    public static IMessageGateway Create(MessagingConfig cfg, HttpClient http) => cfg.Provider switch
    {
        MessagingProvider.Twilio when cfg.Twilio is not null => new TwilioGateway(cfg.Twilio, http),
        MessagingProvider.Orange when cfg.Orange is not null => new OrangeGateway(cfg.Orange, cfg.WebhookToken, http),
        _ => new SimulationGateway(cfg.WebhookToken),
    };

    /// Mots de désinscription reconnus (sans accents, en majuscules), en français et en anglais.
    private static readonly HashSet<string> OptOut = ["STOP", "ARRET", "STOP PUB", "STOP SMS", "DESABONNER", "DESINSCRIPTION", "UNSUBSCRIBE", "STOPALL"];

    public static bool IsOptOut(string text)
    {
        var noAccents = new string(text.Normalize(NormalizationForm.FormD)
            .Where(ch => CharUnicodeInfo.GetUnicodeCategory(ch) != UnicodeCategory.NonSpacingMark).ToArray());
        var t = Regex.Replace(Regex.Replace(noAccents.ToUpperInvariant(), "[^A-Z ]", " "), @"\s+", " ").Trim();
        return OptOut.Contains(t);
    }

    /// Vrai si l'heure locale (fuseau donné) tombe dans la plage sans envoi [début, fin[.
    public static bool InQuietHours((int Start, int End)? quiet, string timeZone, DateTime? now = null)
    {
        if (quiet is not { } q) return false;
        // Sans base des fuseaux dans l'image, on retombe sur UTC (l'heure de Bamako, sans heure d'été).
        TimeZoneInfo tz;
        try { tz = TimeZoneInfo.FindSystemTimeZoneById(timeZone); }
        catch (Exception e) when (e is TimeZoneNotFoundException or InvalidTimeZoneException) { tz = TimeZoneInfo.Utc; }
        var hour = TimeZoneInfo.ConvertTimeFromUtc(now ?? DateTime.UtcNow, tz).Hour;
        return q.Start < q.End ? hour >= q.Start && hour < q.End : hour >= q.Start || hour < q.End;
    }
}
