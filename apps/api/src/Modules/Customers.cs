using Jatigi.Auth;
using Jatigi.Core;

namespace Jatigi.Modules;

/// Réglages de l'institution, avec valeurs par défaut quand rien n'est paramétré.
public static class Settings
{
    public static readonly Dictionary<string, int> Defaults = new()
    {
        ["complaint_ack_days"] = 2,
        ["complaint_response_days"] = 30,
        ["kyc_review_months_low"] = 36,
        ["kyc_review_months_medium"] = 24,
        ["kyc_review_months_high"] = 12,
    };

    /// Lit les réglages dans la transaction courante (la RLS limite à l'institution).
    public static async Task<Dictionary<string, int>> Get(Tx t)
    {
        var s = new Dictionary<string, int>(Defaults);
        var row = await t.One("SELECT * FROM institution_settings LIMIT 1");
        if (row is not null)
            foreach (var k in Defaults.Keys)
                if (row.TryGetValue(k, out var v) && v is not null) s[k] = Convert.ToInt32(v);
        return s;
    }
}

public static class Customers
{
    private const string Columns = """
        id, external_ref, kind, first_name, last_name, company_name, birth_date::text AS birth_date,
        phone, email, branch_code, segment, kyc_status, risk_level, pep, kyc_reviewed_at,
        kyc_next_review_on::text AS kyc_next_review_on, assigned_to, marketing_opt_in, marketing_opt_in_at, source_updated_at, updated_at
        """;

    public static void Map(RouteGroupBuilder api, Db db)
    {
        string[] readers = [Role.Agent, Role.Compliance, Role.Credit, Role.Claims, Role.Admin];

        // Recherche par nom, raison sociale, téléphone ou référence SIB.
        api.Get("/customers", async r =>
        {
            if (!int.TryParse(r.Query("page") ?? "1", out var page) || page < 1) throw new BadRequest("page doit être un entier ≥ 1.");
            if (!int.TryParse(r.Query("pageSize") ?? "20", out var size) || size < 1 || size > 100) throw new BadRequest("pageSize doit être entre 1 et 100.");
            var q = r.Query("q");
            var assignedTo = r.Query("mine") == "1" ? r.P.Username : null;
            return await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                var args = new List<object?>();
                var filters = new List<string>();
                if (!string.IsNullOrWhiteSpace(q))
                {
                    args.Add($"%{q.Trim().ToLowerInvariant()}%");
                    var n = args.Count;
                    filters.Add($"""
                        (lower(coalesce(last_name, '') || ' ' || coalesce(first_name, '') || ' ' || coalesce(company_name, ''))
                         LIKE ${n} OR phone LIKE ${n} OR lower(external_ref) LIKE ${n})
                        """);
                }
                if (assignedTo is not null)
                {
                    args.Add(assignedTo);
                    filters.Add($"assigned_to = ${args.Count}");
                }
                var where = filters.Count > 0 ? "WHERE " + string.Join(" AND ", filters) : "";
                var total = int.Parse((await t.One($"SELECT count(*) FROM customers {where}", [.. args]))!.Str("count"));
                args.Add(size);
                args.Add((page - 1) * size);
                var items = await t.Query($"""
                    SELECT {Columns} FROM customers {where}
                    ORDER BY lower(coalesce(last_name, company_name)), lower(first_name), id
                    LIMIT ${args.Count - 1} OFFSET ${args.Count}
                    """, [.. args]);
                return new { total, page, pageSize = size, items };
            });
        }).Roles(readers);

        // Affectation du portefeuille : décidée par l'administrateur.
        api.Put("/customers/{id}/assignee", async r =>
        {
            var id = r.Route("id");
            var assignee = r.Body.OptionalString("assignee", 120);
            if (!Ids.IsUuid(id)) throw new NotFound("Client introuvable.");
            return await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                var row = await t.One("UPDATE customers SET assigned_to = $2, updated_at = now() WHERE id = $1 RETURNING id, assigned_to", id, assignee)
                    ?? throw new NotFound("Client introuvable.");
                await Audit.Record(t, r.P.InstitutionId, r.P.Username, "ASSIGN", "customer", id, new { assignee });
                return row;
            });
        }).Roles(Role.Admin);

        // Fiche client avec ses comptes ; chaque consultation est tracée.
        api.Get("/customers/{id}", async r =>
        {
            var id = r.Route("id");
            if (!Ids.IsUuid(id)) throw new NotFound("Client introuvable.");
            return await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                var customer = await t.One($"SELECT {Columns} FROM customers WHERE id = $1", id) ?? throw new NotFound("Client introuvable.");
                customer["accounts"] = await t.Query("""
                    SELECT id, external_ref, product_code, currency, balance::text AS balance, status, opened_at::text AS opened_at
                    FROM accounts WHERE customer_id = $1 ORDER BY opened_at NULLS LAST, external_ref
                    """, id);
                await Audit.Record(t, r.P.InstitutionId, r.P.Username, "VIEW", "customer", id);
                return customer;
            });
        }).Roles(readers);
    }
}

public static class Kyc
{
    public static readonly string[] Decisions = ["VALID", "PENDING", "EXPIRED"];
    public static readonly string[] RiskLevels = ["LOW", "MEDIUM", "HIGH"];

    /// Prochaine revue : un dossier non validé est à revoir tout de suite ; une PPE est traitée en risque élevé.
    public static int NextReviewMonths(string decision, string riskLevel, bool pep, IReadOnlyDictionary<string, int> s)
    {
        if (decision != "VALID") return 0;
        if (pep || riskLevel == "HIGH") return s["kyc_review_months_high"];
        return riskLevel == "MEDIUM" ? s["kyc_review_months_medium"] : s["kyc_review_months_low"];
    }

    public static void Map(RouteGroupBuilder api, Db db)
    {
        // Seule la conformité enregistre une revue.
        api.Post("/customers/{id}/kyc-reviews", async r =>
        {
            var b = r.Body;
            var decision = b.Enum("decision", Decisions);
            var risk = b.Enum("riskLevel", RiskLevels);
            var pep = b.Boolean("pep");
            var notes = b.String("notes", 4000);
            var id = r.Route("id");
            if (!Ids.IsUuid(id)) throw new NotFound("Client introuvable.");
            return await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                if (await t.One("SELECT 1 FROM customers WHERE id = $1 FOR UPDATE", id) is null) throw new NotFound("Client introuvable.");
                var months = NextReviewMonths(decision, risk, pep, await Settings.Get(t));
                var review = (await t.One("""
                    INSERT INTO kyc_reviews (institution_id, customer_id, decision, risk_level, pep, notes, next_review_on, reviewed_by)
                    VALUES ($1, $2, $3, $4, $5, $6, (current_date + make_interval(months => $7))::date, $8)
                    RETURNING id, decision, risk_level, pep, notes, next_review_on::text AS next_review_on, reviewed_by, created_at
                    """, r.P.InstitutionId, id, decision, risk, pep, notes, months, r.P.Username))!;
                await t.Exec("""
                    UPDATE customers SET kyc_status = $2, risk_level = $3, pep = $4, kyc_reviewed_at = now(),
                      kyc_next_review_on = $5::date, updated_at = now() WHERE id = $1
                    """, id, decision, risk, pep, review["next_review_on"]);
                await Audit.Record(t, r.P.InstitutionId, r.P.Username, "KYC_REVIEW", "customer", id, new { decision, risk, pep });
                return review;
            });
        }).Roles(Role.Compliance);

        api.Get("/customers/{id}/kyc-reviews", async r =>
        {
            var id = r.Route("id");
            if (!Ids.IsUuid(id)) throw new NotFound("Client introuvable.");
            return await db.WithInstitution(r.P.InstitutionId, t => t.Query("""
                SELECT id, decision, risk_level, pep, notes, next_review_on::text AS next_review_on, reviewed_by, created_at
                FROM kyc_reviews WHERE customer_id = $1 ORDER BY created_at DESC
                """, id));
        }).Roles(Role.Agent, Role.Compliance, Role.Admin);

        // Liste de travail de la conformité, les plus urgents en premier.
        api.Get("/kyc/worklist", async r => await db.WithInstitution(r.P.InstitutionId, t => t.Query("""
            SELECT id, external_ref, kind, first_name, last_name, company_name, kyc_status, risk_level, pep,
                   kyc_next_review_on::text AS kyc_next_review_on, kyc_reviewed_at,
                   CASE
                     WHEN kyc_status = 'EXPIRED' THEN 'EXPIRED'
                     WHEN kyc_next_review_on < current_date THEN 'OVERDUE'
                     WHEN kyc_status = 'PENDING' THEN 'PENDING'
                     WHEN kyc_reviewed_at IS NULL THEN 'NEVER_REVIEWED'
                     ELSE 'DUE_SOON'
                   END AS reason
            FROM customers
            WHERE kyc_status <> 'VALID'
               OR kyc_next_review_on <= current_date + 30
               OR ((pep OR risk_level = 'HIGH') AND kyc_reviewed_at IS NULL)
            ORDER BY CASE kyc_status WHEN 'EXPIRED' THEN 0 WHEN 'PENDING' THEN 1 ELSE 2 END,
                     kyc_next_review_on NULLS FIRST, lower(coalesce(last_name, company_name))
            LIMIT 500
            """))).Roles(Role.Compliance, Role.Admin);
    }
}
