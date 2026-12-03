using System.Globalization;
using Jatigi.Auth;
using Jatigi.Core;

namespace Jatigi.Modules;

/// Portefeuille commercial : contacts avec les clients, actions à faire, opportunités.
public static class Sales
{
    public static readonly string[] InteractionKinds = ["CALL", "VISIT", "MEETING", "EMAIL", "WHATSAPP", "NOTE"];
    public static readonly string[] Products = ["ACCOUNT", "SAVINGS", "LOAN", "CARD", "MOBILE", "INSURANCE", "OTHER"];
    public static readonly string[] Stages = ["LEAD", "QUALIFIED", "PROPOSAL", "WON", "LOST"];

    public const string CustomerName = "CASE WHEN c.kind = 'COMPANY' THEN c.company_name ELSE concat_ws(' ', c.first_name, c.last_name) END";
    private const string OppColumns = $"""
        o.id, o.customer_id, {CustomerName} AS customer_name, o.product, o.title, o.amount::text AS amount,
        o.currency, o.stage, o.expected_close_on::text AS expected_close_on, o.owner, o.lost_reason, o.created_at, o.updated_at, o.closed_at
        """;

    public static void Map(RouteGroupBuilder api, Db db)
    {
        string[] all = [Role.Agent, Role.Compliance, Role.Admin];
        string[] sellers = [Role.Agent, Role.Admin];

        api.Post("/customers/{id}/interactions", async r =>
        {
            var b = r.Body;
            var occurredAt = b.OptionalString("occurredAt", 40);
            if (occurredAt is not null && !DateTime.TryParse(occurredAt, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal, out _))
                throw new BadRequest("« occurredAt » doit être une date ISO.");
            var kind = b.Enum("kind", InteractionKinds);
            var summary = b.String("summary", 4000);
            var nextAction = b.OptionalString("nextAction", 300);
            var nextActionOn = b.OptionalDate("nextActionOn");
            if ((nextAction is null) != (nextActionOn is null))
                throw new BadRequest("Indiquez la prochaine action et sa date, ou ni l’une ni l’autre.");
            var customerId = r.Route("id");
            return await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                await RequireCustomer(t, customerId);
                return await t.One("""
                    INSERT INTO interactions (institution_id, customer_id, kind, summary, occurred_at, next_action, next_action_on, created_by)
                    VALUES ($1, $2, $3, $4, coalesce($5::timestamptz, now()), $6, $7, $8)
                    RETURNING id, kind, summary, occurred_at, next_action, next_action_on::text AS next_action_on, next_action_done_at, created_by
                    """, r.P.InstitutionId, customerId, kind, summary, occurredAt, nextAction, nextActionOn, r.P.Username);
            });
        }).Roles(sellers);

        api.Get("/customers/{id}/interactions", async r => await db.WithInstitution(r.P.InstitutionId, async t =>
        {
            await RequireCustomer(t, r.Route("id"));
            return await t.Query("""
                SELECT id, kind, summary, occurred_at, next_action, next_action_on::text AS next_action_on, next_action_done_at, created_by
                FROM interactions WHERE customer_id = $1 ORDER BY occurred_at DESC LIMIT 200
                """, r.Route("id"));
        })).Roles(all);

        api.Post("/interactions/{id}/done", async r =>
        {
            var id = r.Route("id");
            if (!Ids.IsUuid(id)) throw new NotFound("Action introuvable.");
            return await db.WithInstitution(r.P.InstitutionId, async t => await t.One("""
                UPDATE interactions SET next_action_done_at = now()
                WHERE id = $1 AND next_action IS NOT NULL AND next_action_done_at IS NULL RETURNING id, next_action_done_at
                """, id) ?? throw new NotFound("Action introuvable ou déjà faite."));
        }).Roles(sellers);

        // Agenda du chargé : actions non faites qu'il a prévues ou qui portent sur ses clients, retards en tête.
        api.Get("/agenda", async r => await db.WithInstitution(r.P.InstitutionId, t => t.Query($"""
            SELECT i.id, i.customer_id, {CustomerName} AS customer_name, i.next_action, i.next_action_on::text AS next_action_on,
                   (i.next_action_on < current_date) AS overdue
            FROM interactions i JOIN customers c ON c.id = i.customer_id
            WHERE i.next_action IS NOT NULL AND i.next_action_done_at IS NULL AND (i.created_by = $1 OR c.assigned_to = $1)
            ORDER BY i.next_action_on, i.created_at LIMIT 200
            """, r.P.Username))).Roles(sellers);

        api.Post("/opportunities", async r =>
        {
            var b = r.Body;
            var customerId = b.String("customerId", 64);
            var product = b.Enum("product", Products);
            var title = b.String("title", 200);
            var amount = b.OptionalNumber("amount", 0, 1e13);
            var expected = b.OptionalDate("expectedCloseOn");
            return await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                await RequireCustomer(t, customerId, badRequest: true);
                var id = (await t.One("""
                    INSERT INTO opportunities (institution_id, customer_id, product, title, amount, expected_close_on, owner, created_by)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING id
                    """, r.P.InstitutionId, customerId, product, title, amount, expected, r.P.Username))!.Str("id");
                return await LoadOpportunity(t, id);
            });
        }).Roles(sellers);

        api.Get("/opportunities", async r =>
        {
            var where = new List<string>();
            var args = new List<object?>();
            if (r.Query("mine") == "1")
            {
                args.Add(r.P.Username);
                where.Add($"o.owner = ${args.Count}");
            }
            var customerId = r.Query("customerId");
            if (!string.IsNullOrEmpty(customerId))
            {
                if (!Ids.IsUuid(customerId)) return Array.Empty<object>();
                args.Add(customerId);
                where.Add($"o.customer_id = ${args.Count}");
            }
            if (r.Query("all") != "1") where.Add("(o.stage NOT IN ('WON', 'LOST') OR o.closed_at > now() - interval '30 days')");
            return await db.WithInstitution(r.P.InstitutionId, t => t.Query($"""
                SELECT {OppColumns} FROM opportunities o JOIN customers c ON c.id = o.customer_id
                {(where.Count > 0 ? "WHERE " + string.Join(" AND ", where) : "")}
                ORDER BY o.expected_close_on NULLS LAST, o.created_at DESC LIMIT 500
                """, [.. args]));
        }).Roles(all);

        // Synthèse du pipeline par étape : nombre et montant (FCFA uniquement).
        api.Get("/opportunities/summary", async r => await db.WithInstitution(r.P.InstitutionId, t => t.Query("""
            SELECT stage, count(*)::int AS count, coalesce(sum(amount) FILTER (WHERE currency = 'XOF'), 0)::text AS amount
            FROM opportunities
            WHERE ($1::text IS NULL OR owner = $1) AND (stage NOT IN ('WON', 'LOST') OR closed_at > now() - interval '30 days')
            GROUP BY stage
            """, r.Query("mine") == "1" ? r.P.Username : null))).Roles(all);

        // Changement d'étape, de montant ou d'échéance. Une opportunité gagnée ou perdue est figée.
        api.Patch("/opportunities/{id}", async r =>
        {
            var b = r.Body;
            var stage = b.OptionalEnum("stage", Stages);
            var amount = b.OptionalNumber("amount", 0, 1e13);
            var expected = b.OptionalDate("expectedCloseOn");
            var lostReason = b.OptionalString("lostReason", 1000);
            var id = r.Route("id");
            if (!Ids.IsUuid(id)) throw new NotFound("Opportunité introuvable.");
            if (stage == "LOST" && lostReason is null) throw new BadRequest("Indiquez pourquoi l’opportunité est perdue (lostReason).");
            return await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                var current = await t.One("SELECT stage FROM opportunities WHERE id = $1 FOR UPDATE", id) ?? throw new NotFound("Opportunité introuvable.");
                var from = current.Str("stage");
                if (from is "WON" or "LOST") throw new Conflict("Cette opportunité est close : elle ne peut plus changer.");
                await t.Exec("""
                    UPDATE opportunities SET
                      stage = coalesce($2, stage),
                      amount = coalesce($3, amount),
                      expected_close_on = coalesce($4::date, expected_close_on),
                      lost_reason = CASE WHEN $2 = 'LOST' THEN $5 ELSE lost_reason END,
                      closed_at = CASE WHEN $2 IN ('WON', 'LOST') THEN now() ELSE closed_at END,
                      updated_at = now()
                    WHERE id = $1
                    """, id, stage, amount, expected, lostReason);
                if (stage is not null && stage != from)
                    await Audit.Record(t, r.P.InstitutionId, r.P.Username, "STAGE", "opportunity", id, new { from, to = stage });
                return await LoadOpportunity(t, id);
            });
        }).Roles(sellers);
    }

    public static Task<Row?> LoadOpportunity(Tx t, string id) =>
        t.One($"SELECT {OppColumns} FROM opportunities o JOIN customers c ON c.id = o.customer_id WHERE o.id = $1", id);

    public static async Task RequireCustomer(Tx t, string id, bool badRequest = false)
    {
        if (!Ids.IsUuid(id) || await t.One("SELECT 1 FROM customers WHERE id = $1", id) is null)
            throw badRequest ? new BadRequest("Client introuvable.") : (ApiException)new NotFound("Client introuvable.");
    }
}
