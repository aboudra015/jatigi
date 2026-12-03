using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Jatigi.Auth;
using Jatigi.Core;
using Jatigi.Messaging;

namespace Jatigi.Modules;

public static class Campaigns
{
    public static readonly string[] Channels = ["SMS", "WHATSAPP", "EMAIL"];

    /// Longueur maximale d'un message selon le canal (SMS : 3 segments de 153 caractères).
    public static readonly Dictionary<string, int> MaxLength = new() { ["SMS"] = 459, ["WHATSAPP"] = 1000, ["EMAIL"] = 5000 };

    /// Filtres de ciblage contrôlés et nettoyés ; seules les clés renseignées sont gardées.
    public static Dictionary<string, object> CleanFilters(JsonNode? raw)
    {
        var f = new Dictionary<string, object>();
        if (raw is null) return f;
        if (raw is not JsonObject r) throw new BadRequest("« filters » doit être un objet.");
        string[]? List(string name)
        {
            var v = r[name];
            if (v is null) return null;
            if (v is not JsonArray a || a.Any(x => x is not JsonValue jv || !jv.TryGetValue<string>(out var s) || s.Length > 40))
                throw new BadRequest($"« filters.{name} » doit être une liste de codes.");
            var codes = a.Select(x => x!.GetValue<string>().Trim().ToUpperInvariant()).Where(x => x.Length > 0).Distinct().ToArray();
            return codes.Length > 0 ? codes : null;
        }
        var kindNode = r["kind"];
        string? kind = null;
        if (kindNode is not null)
        {
            if (kindNode is not JsonValue kv || !kv.TryGetValue<string>(out kind) || kind is not ("PERSON" or "COMPANY"))
                throw new BadRequest("« filters.kind » doit valoir PERSON ou COMPANY.");
        }
        // Même ordre de contrôle que la version précédente : segments, branches, productCodes, puis kind.
        if (List("segments") is { } seg) f["segments"] = seg;
        if (List("branches") is { } br) f["branches"] = br;
        if (List("productCodes") is { } pc) f["productCodes"] = pc;
        if (kind is not null) f["kind"] = kind;
        return f;
    }

    /// Message personnalisé : {prenom} et {nom} sont remplacés pour chaque client.
    public static string Personalize(string template, string? firstName, string? lastName, string? companyName) =>
        template.Replace("{prenom}", firstName ?? companyName ?? "").Replace("{nom}", lastName ?? companyName ?? "");

    /// Ciblage : clients consentants qui ont une adresse pour le canal (téléphone pour SMS et WhatsApp, e-mail sinon).
    private static (string Where, object?[] Args) Target(string channel, JsonObject? f, bool requireConsent = true)
    {
        var args = new List<object?>();
        var where = new List<string> { channel == "EMAIL" ? "c.email IS NOT NULL" : "c.phone IS NOT NULL" };
        if (requireConsent) where.Add("c.marketing_opt_in");
        string[]? Codes(string k) => f?[k] is JsonArray a ? a.Select(x => x!.GetValue<string>()).ToArray() : null;
        if (Codes("segments") is { } s) { args.Add(s); where.Add($"upper(c.segment) = ANY(${args.Count})"); }
        if (Codes("branches") is { } b) { args.Add(b); where.Add($"upper(c.branch_code) = ANY(${args.Count})"); }
        if (f?["kind"] is JsonValue k) { args.Add(k.GetValue<string>()); where.Add($"c.kind = ${args.Count}"); }
        if (Codes("productCodes") is { } pc)
        {
            args.Add(pc);
            where.Add($"EXISTS (SELECT 1 FROM accounts a WHERE a.customer_id = c.id AND a.status = 'OPEN' AND upper(a.product_code) = ANY(${args.Count}))");
        }
        return (string.Join(" AND ", where), args.ToArray());
    }

    private static JsonObject ToNode(Dictionary<string, object> f) => (JsonObject)JsonSerializer.SerializeToNode(f, Json.Options)!;

    public static void Map(RouteGroupBuilder api, Db db, MessagingService messaging)
    {
        // Nombre de clients touchés et ceux exclus faute de consentement, avant de créer la campagne.
        api.Post("/campaigns/preview", async r =>
        {
            var channel = r.Body.Enum("channel", Channels);
            var filters = ToNode(CleanFilters(r.Body.Get("filters")));
            return await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                var (where, args) = Target(channel, filters);
                var reached = int.Parse((await t.One($"SELECT count(*) FROM customers c WHERE {where}", args))!.Str("count"));
                var any = Target(channel, filters, false);
                var all = int.Parse((await t.One($"SELECT count(*) FROM customers c WHERE {any.Where}", any.Args))!.Str("count"));
                return new { reached, excludedNoConsent = all - reached };
            });
        }).Roles(Role.Admin);

        api.Post("/campaigns", async r =>
        {
            var b = r.Body;
            var name = b.String("name", 120);
            var channel = b.Enum("channel", Channels);
            var message = b.String("message", 5000);
            var filters = CleanFilters(b.Get("filters"));
            if (message.Length > MaxLength[channel]) throw new BadRequest($"Message trop long pour ce canal : {MaxLength[channel]} caractères au plus.");
            return await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                var id = (await t.One("INSERT INTO campaigns (institution_id, name, channel, message, filters, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
                    r.P.InstitutionId, name, channel, message, JsonSerializer.Serialize(filters, Json.Options), r.P.Username))!.Str("id");
                return await Load(t, id);
            });
        }).Roles(Role.Admin);

        api.Get("/campaigns", async r => await db.WithInstitution(r.P.InstitutionId, t => t.Query("""
            SELECT k.id, k.name, k.channel, k.status, k.recipients_count, k.created_by, k.created_at, k.launched_at, k.send_status, k.provider,
                   (SELECT count(*)::int FROM campaign_recipients r WHERE r.campaign_id = k.id AND r.status = 'DELIVERED') AS delivered,
                   (SELECT count(*)::int FROM campaign_recipients r WHERE r.campaign_id = k.id AND r.status IN ('SENT', 'DELIVERED')) AS sent,
                   (SELECT count(*)::int FROM campaign_recipients r WHERE r.campaign_id = k.id AND r.status = 'FAILED') AS failed
            FROM campaigns k ORDER BY k.created_at DESC LIMIT 200
            """))).Roles(Role.Admin, Role.Compliance);

        api.Get("/campaigns/{id}", async r => await db.WithInstitution(r.P.InstitutionId, t => Load(t, r.Route("id")))).Roles(Role.Admin, Role.Compliance);

        // Préparation : la liste des destinataires et leurs messages sont figés.
        api.Post("/campaigns/{id}/launch", async r =>
        {
            var id = r.Route("id");
            if (!Ids.IsUuid(id)) throw new NotFound("Campagne introuvable.");
            return await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                var camp = await t.One("SELECT channel, message, filters, status FROM campaigns WHERE id = $1 FOR UPDATE", id) ?? throw new NotFound("Campagne introuvable.");
                if (camp.Str("status") != "DRAFT") throw new Conflict("Cette campagne est déjà lancée.");
                var channel = camp.Str("channel");
                var (where, args) = Target(channel, camp["filters"] as JsonObject);
                var targets = await t.Query($"""
                    SELECT c.id, c.first_name, c.last_name, c.company_name, {(channel == "EMAIL" ? "c.email" : "c.phone")} AS address
                    FROM customers c WHERE {where}
                    """, args);
                if (targets.Count == 0) throw new Conflict("Aucun client consentant ne correspond à ce ciblage.");
                foreach (var x in targets)
                    await t.Exec("INSERT INTO campaign_recipients (institution_id, campaign_id, customer_id, address, message) VALUES ($1, $2, $3, $4, $5)",
                        r.P.InstitutionId, id, x["id"], x["address"],
                        Personalize(camp.Str("message"), x.StrOrNull("first_name"), x.StrOrNull("last_name"), x.StrOrNull("company_name")));
                await t.Exec("UPDATE campaigns SET status = 'READY', recipients_count = $2, launched_at = now(), launched_by = $3 WHERE id = $1",
                    id, targets.Count, r.P.Username);
                await Audit.Record(t, r.P.InstitutionId, r.P.Username, "LAUNCH", "campaign", id, new { recipients = targets.Count });
                return await Load(t, id);
            });
        }).Roles(Role.Admin);

        // Fichier pour un prestataire d'envoi externe.
        api.Get("/campaigns/{id}/recipients.csv", async r =>
        {
            var id = r.Route("id");
            if (!Ids.IsUuid(id)) throw new NotFound("Campagne introuvable.");
            var csv = await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                var camp = await t.One("SELECT status FROM campaigns WHERE id = $1", id) ?? throw new NotFound("Campagne introuvable.");
                if (camp.Str("status") != "READY") throw new Conflict("Lancez la campagne avant d’exporter ses destinataires.");
                var rows = await t.Query("SELECT address, message FROM campaign_recipients WHERE campaign_id = $1 ORDER BY address", id);
                await Audit.Record(t, r.P.InstitutionId, r.P.Username, "EXPORT", "campaign", id);
                return Csv.Bom + string.Join("\r\n", new[] { "destinataire;message" }.Concat(rows.Select(x => $"{Csv.Cell(x["address"])};{Csv.Cell(x["message"])}"))) + "\r\n";
            });
            return new RawResult("text/csv; charset=utf-8", csv, FileName: "destinataires.csv");
        }).Roles(Role.Admin);

        // Consentement aux messages commerciaux, recueilli par le chargé et tracé.
        api.Put("/customers/{id}/marketing-consent", async r =>
        {
            var optIn = r.Body.Boolean("optIn");
            var id = r.Route("id");
            if (!Ids.IsUuid(id)) throw new NotFound("Client introuvable.");
            return await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                var row = await t.One("""
                    UPDATE customers SET marketing_opt_in = $2, marketing_opt_in_at = now(), marketing_opt_in_by = $3, updated_at = now()
                    WHERE id = $1 RETURNING id, marketing_opt_in, marketing_opt_in_at, marketing_opt_in_by
                    """, id, optIn, r.P.Username) ?? throw new NotFound("Client introuvable.");
                await Audit.Record(t, r.P.InstitutionId, r.P.Username, optIn ? "CONSENT_GIVEN" : "CONSENT_WITHDRAWN", "customer", id);
                return row;
            });
        }).Roles(Role.Agent, Role.Admin);

        async Task<Row> Load(Tx t, string id)
        {
            if (!Ids.IsUuid(id)) throw new NotFound("Campagne introuvable.");
            var row = await t.One("SELECT * FROM campaigns WHERE id = $1", id) ?? throw new NotFound("Campagne introuvable.");
            row.Remove("institution_id");
            var (counts, failures) = await messaging.Progress(t, id);
            row["counts"] = counts;
            row["failures"] = failures;
            return row;
        }
    }
}
