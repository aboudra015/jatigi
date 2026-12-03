using System.Globalization;
using Jatigi.Auth;
using Jatigi.Core;

namespace Jatigi.Modules;

public static class Csv
{
    /// Cellule CSV « ; » : entre guillemets si elle contient un séparateur, un guillemet ou un saut de ligne.
    public static string Cell(object? v)
    {
        var s = v switch
        {
            null => "",
            double d => d.ToString(CultureInfo.InvariantCulture),
            _ => Convert.ToString(v, CultureInfo.InvariantCulture) ?? "",
        };
        return s.IndexOfAny([';', '"', '\n', '\r']) >= 0 ? $"\"{s.Replace("\"", "\"\"")}\"" : s;
    }

    public const string Bom = "﻿";
}

public static class Complaints
{
    public static readonly string[] Channels = ["AGENCY", "PHONE", "EMAIL", "WHATSAPP", "MAIL", "OTHER"];
    public static readonly string[] Categories = ["FEES", "TRANSACTION", "CREDIT", "CARD", "MOBILE", "SERVICE", "OTHER"];
    public static readonly string[] Outcomes = ["RESOLVED", "REJECTED"];
    public static readonly string[] Filters = ["open", "overdue", "closed", "all"];

    private static readonly Dictionary<string, string> ChannelLabel = new()
    { ["AGENCY"] = "Agence", ["PHONE"] = "Téléphone", ["EMAIL"] = "E-mail", ["WHATSAPP"] = "WhatsApp", ["MAIL"] = "Courrier", ["OTHER"] = "Autre" };
    private static readonly Dictionary<string, string> CategoryLabel = new()
    {
        ["FEES"] = "Frais et commissions", ["TRANSACTION"] = "Opération", ["CREDIT"] = "Crédit", ["CARD"] = "Carte",
        ["MOBILE"] = "Banque mobile", ["SERVICE"] = "Accueil et service", ["OTHER"] = "Autre",
    };
    private static readonly Dictionary<string, string> StatusLabel = new()
    { ["NEW"] = "Reçue", ["ACKNOWLEDGED"] = "Accusé envoyé", ["RESOLVED"] = "Résolue", ["REJECTED"] = "Non fondée" };

    /// Colonnes d'une réclamation, avec le nom du client et les retards calculés à la volée.
    private const string Select = """
        SELECT r.id, r.reference, r.customer_id, r.channel, r.category, r.subject, r.description, r.status, r.assigned_to,
               r.received_at, r.ack_due_at, r.response_due_at, r.acknowledged_at, r.closed_at, r.resolution, r.created_by,
               c.external_ref AS customer_ref,
               CASE WHEN c.kind = 'COMPANY' THEN c.company_name ELSE concat_ws(' ', c.first_name, c.last_name) END AS customer_name,
               (r.status = 'NEW' AND now() > r.ack_due_at) AS ack_overdue,
               (r.status IN ('NEW', 'ACKNOWLEDGED') AND now() > r.response_due_at) AS response_overdue
        FROM complaints r JOIN customers c ON c.id = r.customer_id
        """;

    public static void Map(RouteGroupBuilder api, Db db)
    {
        string[] all = [Role.Agent, Role.Compliance, Role.Admin];

        api.Post("/complaints", async r =>
        {
            var b = r.Body;
            var customerId = b.String("customerId", 64);
            var channel = b.Enum("channel", Channels);
            var category = b.Enum("category", Categories);
            var subject = b.String("subject", 200);
            var description = b.String("description", 4000);
            if (!Ids.IsUuid(customerId)) throw new BadRequest("Client inconnu.");
            return await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                if (await t.One("SELECT 1 FROM customers WHERE id = $1", customerId) is null) throw new BadRequest("Client inconnu.");
                var s = await Settings.Get(t);
                var id = (await t.One("""
                    INSERT INTO complaints (institution_id, reference, customer_id, channel, category, subject, description,
                      ack_due_at, response_due_at, created_by)
                    VALUES ($1, 'REC-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('complaint_number_seq')::text, 6, '0'),
                      $2, $3, $4, $5, $6, now() + make_interval(days => $7), now() + make_interval(days => $8), $9)
                    RETURNING id
                    """, r.P.InstitutionId, customerId, channel, category, subject, description,
                    s["complaint_ack_days"], s["complaint_response_days"], r.P.Username))!.Str("id");
                await Event(t, r.P, id, "CREATED", null);
                await Audit.Record(t, r.P.InstitutionId, r.P.Username, "CREATE", "complaint", id);
                return await Load(t, id);
            });
        }).Roles(all);

        api.Get("/complaints", async r =>
        {
            var filter = r.Query("filter") ?? "open";
            if (!Filters.Contains(filter)) throw new BadRequest($"filter doit valoir : {string.Join(", ", Filters)}.");
            var customerId = r.Query("customerId");
            var where = new List<string>();
            var args = new List<object?>();
            if (filter == "open") where.Add("r.status IN ('NEW', 'ACKNOWLEDGED')");
            if (filter == "closed") where.Add("r.status IN ('RESOLVED', 'REJECTED')");
            if (filter == "overdue")
                where.Add("((r.status = 'NEW' AND now() > r.ack_due_at) OR (r.status IN ('NEW', 'ACKNOWLEDGED') AND now() > r.response_due_at))");
            if (!string.IsNullOrEmpty(customerId))
            {
                if (!Ids.IsUuid(customerId)) return Array.Empty<object>();
                args.Add(customerId);
                where.Add($"r.customer_id = ${args.Count}");
            }
            return await db.WithInstitution(r.P.InstitutionId, t => t.Query($"""
                {Select} {(where.Count > 0 ? "WHERE " + string.Join(" AND ", where) : "")}
                ORDER BY (r.status IN ('NEW', 'ACKNOWLEDGED')) DESC, r.response_due_at, r.received_at DESC LIMIT 500
                """, [.. args]));
        }).Roles(all);

        // Export pour le reporting réglementaire (UTF-8 avec BOM, séparateur « ; »).
        api.Get("/complaints/export.csv", async r =>
        {
            var from = r.Query("from");
            var to = r.Query("to");
            static bool IsDate(string? s) => s is not null && System.Text.RegularExpressions.Regex.IsMatch(s, @"^\d{4}-\d{2}-\d{2}$");
            if (!IsDate(from) || !IsDate(to) || string.CompareOrdinal(from, to) > 0)
                throw new BadRequest("Indiquez une période valide : from et to au format AAAA-MM-JJ.");
            var rows = await db.WithInstitution(r.P.InstitutionId, t =>
                t.Query($"{Select} WHERE r.received_at >= $1::date AND r.received_at < $2::date + 1 ORDER BY r.received_at", from, to));
            static string Day(object? d) => d is string s ? s[..10] : "";
            static string YesNo(bool? ok) => ok is null ? "" : ok.Value ? "oui" : "non";
            static DateTime? Dt(object? v) => v is string s ? DateTime.Parse(s, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal) : null;
            string[] header = ["Référence", "Reçue le", "Client", "N° client", "Canal", "Catégorie", "Objet", "Statut",
                "Accusé le", "Accusé dans le délai", "Clôturée le", "Réponse dans le délai", "Durée (jours)"];
            var lines = rows.Select(x =>
            {
                bool? ackOk = Dt(x["acknowledged_at"]) is { } a ? a <= Dt(x["ack_due_at"]) : x.Bool("ack_overdue") ? false : null;
                bool? respOk = Dt(x["closed_at"]) is { } cl ? cl <= Dt(x["response_due_at"]) : x.Bool("response_overdue") ? false : null;
                object days = Dt(x["closed_at"]) is { } c2 ? (int)Math.Ceiling((c2 - Dt(x["received_at"])!.Value).TotalMilliseconds / 864e5) : "";
                object?[] cells = [x["reference"], Day(x["received_at"]), x["customer_name"], x["customer_ref"],
                    ChannelLabel[x.Str("channel")], CategoryLabel[x.Str("category")], x["subject"], StatusLabel[x.Str("status")],
                    Day(x["acknowledged_at"]), YesNo(ackOk), Day(x["closed_at"]), YesNo(respOk), days];
                return string.Join(';', cells.Select(Csv.Cell));
            });
            var csv = Csv.Bom + string.Join("\r\n", new[] { string.Join(';', header) }.Concat(lines)) + "\r\n";
            return new RawResult("text/csv; charset=utf-8", csv, FileName: "reclamations.csv");
        }).Roles(Role.Compliance, Role.Admin);

        api.Get("/complaints/{id}", async r => await db.WithInstitution(r.P.InstitutionId, t => Load(t, r.Route("id")))).Roles(all);

        api.Post("/complaints/{id}/acknowledge", r => Transition(db, r, ["NEW"], async t =>
        {
            await t.Exec("UPDATE complaints SET status = 'ACKNOWLEDGED', acknowledged_at = now() WHERE id = $1", r.Route("id"));
            await Event(t, r.P, r.Route("id"), "ACKNOWLEDGED", null);
        })).Roles(all);

        api.Post("/complaints/{id}/assign", r =>
        {
            var assignee = r.Body.String("assignee", 120);
            return Transition(db, r, ["NEW", "ACKNOWLEDGED"], async t =>
            {
                await t.Exec("UPDATE complaints SET assigned_to = $2 WHERE id = $1", r.Route("id"), assignee);
                await Event(t, r.P, r.Route("id"), "ASSIGNED", assignee);
            });
        }).Roles(all);

        api.Post("/complaints/{id}/notes", r =>
        {
            var text = r.Body.String("text", 4000);
            return Transition(db, r, ["NEW", "ACKNOWLEDGED", "RESOLVED", "REJECTED"], t => Event(t, r.P, r.Route("id"), "NOTE", text));
        }).Roles(all);

        // Clôture : une réclamation close sans accusé préalable est réputée accusée à la clôture.
        api.Post("/complaints/{id}/close", r =>
        {
            var b = r.Body;
            var outcome = b.Enum("outcome", Outcomes);
            var resolution = b.String("resolution", 4000);
            return Transition(db, r, ["NEW", "ACKNOWLEDGED"], async t =>
            {
                await t.Exec("""
                    UPDATE complaints SET status = $2, resolution = $3, closed_at = now(), acknowledged_at = coalesce(acknowledged_at, now())
                    WHERE id = $1
                    """, r.Route("id"), outcome, resolution);
                await Event(t, r.P, r.Route("id"), outcome, resolution);
                await Audit.Record(t, r.P.InstitutionId, r.P.Username, outcome, "complaint", r.Route("id"));
            });
        }).Roles(all);
    }

    private static async Task<object?> Transition(Db db, Req r, string[] allowed, Func<Tx, Task> fn)
    {
        var id = r.Route("id");
        if (!Ids.IsUuid(id)) throw new NotFound("Réclamation introuvable.");
        return await db.WithInstitution(r.P.InstitutionId, async t =>
        {
            var row = await t.One("SELECT status FROM complaints WHERE id = $1 FOR UPDATE", id) ?? throw new NotFound("Réclamation introuvable.");
            if (!allowed.Contains(row.Str("status")))
                throw new Conflict($"Action impossible : la réclamation est au statut « {StatusLabel[row.Str("status")]} ».");
            await fn(t);
            return (object?)await Load(t, id);
        });
    }

    private static async Task<Row> Load(Tx t, string id)
    {
        if (!Ids.IsUuid(id)) throw new NotFound("Réclamation introuvable.");
        var complaint = await t.One($"{Select} WHERE r.id = $1", id) ?? throw new NotFound("Réclamation introuvable.");
        complaint["events"] = await t.Query("SELECT kind, text, actor, at FROM complaint_events WHERE complaint_id = $1 ORDER BY at, id", id);
        return complaint;
    }

    private static Task<int> Event(Tx t, Principal p, string id, string kind, string? text) =>
        t.Exec("INSERT INTO complaint_events (institution_id, complaint_id, kind, text, actor) VALUES ($1, $2, $3, $4, $5)",
            p.InstitutionId, id, kind, text, p.Username);
}
