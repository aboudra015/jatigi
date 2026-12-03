using Jatigi.Auth;
using Jatigi.Core;

namespace Jatigi.Modules;

/// Recouvrement amiable : suivi des impayés remontés par le SIB, relances et promesses de paiement.
public static class Collections
{
    public static readonly string[] ActionKinds = ["CALL", "SMS", "VISIT", "LETTER", "PROMISE", "NOTE"];
    public static readonly string[] Buckets = ["1-30", "31-60", "61-90", "90+"];
    public static readonly string[] Filters = ["open", "broken", "escalated", "settled"];

    /// Tranche de retard, de 1-30 jours à plus de 90 jours.
    public const string BucketSql = """
        CASE WHEN a.days_past_due <= 30 THEN '1-30' WHEN a.days_past_due <= 60 THEN '31-60'
          WHEN a.days_past_due <= 90 THEN '61-90' ELSE '90+' END
        """;

    private const string Select = $"""
        SELECT a.id, a.account_id, a.customer_id, a.amount_due::text AS amount_due, a.currency, a.days_past_due, a.status,
               a.promise_amount::text AS promise_amount, a.promise_date::text AS promise_date, a.first_seen_at, a.settled_at,
               {BucketSql} AS bucket,
               (a.status = 'PROMISE' AND a.promise_date < current_date) AS promise_broken,
               ac.external_ref AS account_ref, ac.product_code,
               c.external_ref AS customer_ref, c.phone, c.assigned_to,
               CASE WHEN c.kind = 'COMPANY' THEN c.company_name ELSE concat_ws(' ', c.first_name, c.last_name) END AS customer_name,
               (SELECT max(at) FROM collection_actions x WHERE x.arrear_id = a.id) AS last_action_at
        FROM arrears a JOIN accounts ac ON ac.id = a.account_id JOIN customers c ON c.id = a.customer_id
        """;

    public static void Map(RouteGroupBuilder api, Db db)
    {
        string[] actors = [Role.Agent, Role.Admin];
        string[] readers = [Role.Agent, Role.Compliance, Role.Admin];

        api.Get("/collections", async r =>
        {
            var filter = r.Query("filter") ?? "open";
            if (!Filters.Contains(filter)) throw new BadRequest($"filter doit valoir : {string.Join(", ", Filters)}.");
            var where = new List<string>();
            var args = new List<object?>();
            if (filter == "open") where.Add("a.status IN ('OPEN', 'PROMISE')");
            if (filter == "broken") where.Add("a.status = 'PROMISE' AND a.promise_date < current_date");
            if (filter == "escalated") where.Add("a.status = 'ESCALATED'");
            if (filter == "settled") where.Add("a.status = 'SETTLED'");
            var bucket = r.Query("bucket");
            if (!string.IsNullOrEmpty(bucket))
            {
                if (!Buckets.Contains(bucket)) throw new BadRequest($"bucket doit valoir : {string.Join(", ", Buckets)}.");
                args.Add(bucket);
                where.Add($"{BucketSql} = ${args.Count}");
            }
            if (r.Query("mine") == "1")
            {
                args.Add(r.P.Username);
                where.Add($"c.assigned_to = ${args.Count}");
            }
            var customerId = r.Query("customerId");
            if (!string.IsNullOrEmpty(customerId))
            {
                if (!Ids.IsUuid(customerId)) return Array.Empty<object>();
                args.Add(customerId);
                where.Add($"a.customer_id = ${args.Count}");
            }
            return await db.WithInstitution(r.P.InstitutionId, t => t.Query(
                $"{Select} {(where.Count > 0 ? "WHERE " + string.Join(" AND ", where) : "")} ORDER BY a.days_past_due DESC, a.amount_due DESC LIMIT 500", [.. args]));
        }).Roles(readers);

        // Synthèse par tranche de retard : nombre de dossiers et montant impayé (FCFA).
        api.Get("/collections/summary", async r => await db.WithInstitution(r.P.InstitutionId, t => t.Query($"""
            SELECT {BucketSql} AS bucket, count(*)::int AS count,
                   coalesce(sum(a.amount_due) FILTER (WHERE a.currency = 'XOF'), 0)::text AS amount,
                   count(*) FILTER (WHERE a.status = 'PROMISE' AND a.promise_date < current_date)::int AS broken
            FROM arrears a WHERE a.status IN ('OPEN', 'PROMISE') GROUP BY 1
            """))).Roles(readers);

        api.Get("/collections/{id}", async r => await db.WithInstitution(r.P.InstitutionId, t => Load(t, r.Route("id")))).Roles(readers);

        // Relance ou promesse de paiement ; une promesse met le dossier en attente jusqu'à la date promise.
        api.Post("/collections/{id}/actions", r =>
        {
            var b = r.Body;
            var kind = b.Enum("kind", ActionKinds);
            var text = b.OptionalString("text", 2000);
            var amount = b.OptionalNumber("promiseAmount", 1, 1e13);
            var date = b.OptionalDate("promiseDate");
            if (kind == "PROMISE" && (amount is null || date is null))
                throw new BadRequest("Une promesse de paiement exige un montant (promiseAmount) et une date (promiseDate).");
            if (kind != "PROMISE" && text is null) throw new BadRequest("Décrivez la relance (text).");
            var id = r.Route("id");
            return Transition(db, r, ["OPEN", "PROMISE"], async t =>
            {
                await t.Exec("""
                    INSERT INTO collection_actions (institution_id, arrear_id, kind, text, promise_amount, promise_date, actor)
                    VALUES ($1, $2, $3, $4, $5, $6, $7)
                    """, r.P.InstitutionId, id, kind, text, amount, date, r.P.Username);
                if (kind == "PROMISE")
                    await t.Exec("UPDATE arrears SET status = 'PROMISE', promise_amount = $2, promise_date = $3 WHERE id = $1", id, amount, date);
            });
        }).Roles(actors);

        // Transmission au contentieux : le dossier sort du recouvrement amiable.
        api.Post("/collections/{id}/escalate", r =>
        {
            var reason = r.Body.String("reason", 2000);
            var id = r.Route("id");
            return Transition(db, r, ["OPEN", "PROMISE"], async t =>
            {
                await t.Exec("UPDATE arrears SET status = 'ESCALATED' WHERE id = $1", id);
                await t.Exec("INSERT INTO collection_actions (institution_id, arrear_id, kind, text, actor) VALUES ($1, $2, 'ESCALATED', $3, $4)",
                    r.P.InstitutionId, id, reason, r.P.Username);
                await Audit.Record(t, r.P.InstitutionId, r.P.Username, "ESCALATE", "arrear", id);
            });
        }).Roles(actors);
    }

    private static async Task<object?> Transition(Db db, Req r, string[] allowed, Func<Tx, Task> fn)
    {
        var id = r.Route("id");
        if (!Ids.IsUuid(id)) throw new NotFound("Dossier introuvable.");
        return await db.WithInstitution(r.P.InstitutionId, async t =>
        {
            var row = await t.One("SELECT status FROM arrears WHERE id = $1 FOR UPDATE", id) ?? throw new NotFound("Dossier introuvable.");
            if (!allowed.Contains(row.Str("status"))) throw new Conflict("Ce dossier n’est plus en recouvrement amiable.");
            await fn(t);
            return (object?)await Load(t, id);
        });
    }

    private static async Task<Row> Load(Tx t, string id)
    {
        if (!Ids.IsUuid(id)) throw new NotFound("Dossier introuvable.");
        var arrear = await t.One($"{Select} WHERE a.id = $1", id) ?? throw new NotFound("Dossier introuvable.");
        arrear["actions"] = await t.Query("""
            SELECT kind, text, promise_amount::text AS promise_amount, promise_date::text AS promise_date, actor, at
            FROM collection_actions WHERE arrear_id = $1 ORDER BY at DESC, id DESC
            """, id);
        return arrear;
    }
}
