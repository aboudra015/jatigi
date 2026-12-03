using Jatigi.Auth;
using Jatigi.Core;

namespace Jatigi.Modules;

/// Assurance : intermédiaires, polices et échéances, sinistres, bancassurance.
public static class Insurance
{
    public static readonly string[] IntermediaryKinds = ["GENERAL_AGENT", "BROKER", "BANK", "DIRECT"];
    public static readonly string[] Products = ["AUTO", "HEALTH", "HOME", "LIFE_SAVINGS", "LOAN_INSURANCE", "TRAVEL", "OTHER"];
    public static readonly string[] Frequencies = ["SINGLE", "ANNUAL", "SEMIANNUAL", "QUARTERLY", "MONTHLY"];
    public static readonly string[] PremiumStatuses = ["UP_TO_DATE", "DUE", "UNPAID"];
    public static readonly string[] PolicyFilters = ["active", "renewals", "premiums", "all"];
    public static readonly string[] ClaimFilters = ["open", "closed", "all"];

    /// Prime ramenée à l'année : sert aux volumes et commissions par intermédiaire.
    public static readonly Dictionary<string, int> AnnualFactor = new() { ["SINGLE"] = 1, ["ANNUAL"] = 1, ["SEMIANNUAL"] = 2, ["QUARTERLY"] = 4, ["MONTHLY"] = 12 };
    public const string AnnualSql = "p.premium_amount * CASE p.premium_frequency WHEN 'SEMIANNUAL' THEN 2 WHEN 'QUARTERLY' THEN 4 WHEN 'MONTHLY' THEN 12 ELSE 1 END";

    private const string Name = "CASE WHEN c.kind = 'COMPANY' THEN c.company_name ELSE concat_ws(' ', c.first_name, c.last_name) END";
    private const string PolicySelect = $"""
        SELECT p.id, p.policy_number, p.customer_id, {Name} AS customer_name, c.external_ref AS customer_ref, p.product,
               p.intermediary_id, i.name AS intermediary_name, i.kind AS intermediary_kind, p.loan_application_id,
               p.start_date::text AS start_date, p.end_date::text AS end_date, p.premium_amount::text AS premium_amount,
               p.premium_frequency, p.premium_status, p.insured_amount::text AS insured_amount, p.currency, p.status,
               (p.end_date - current_date) AS days_to_end, p.created_by, p.created_at
        FROM policies p JOIN customers c ON c.id = p.customer_id LEFT JOIN intermediaries i ON i.id = p.intermediary_id
        """;
    private const string ClaimSelect = $"""
        SELECT k.id, k.reference, k.policy_id, p.policy_number, p.product, k.customer_id, {Name} AS customer_name,
               k.occurred_on::text AS occurred_on, k.declared_at, k.description, k.estimated_amount::text AS estimated_amount,
               k.status, k.decided_by, k.decided_at, k.settled_amount::text AS settled_amount, k.settled_at, k.created_by,
               (current_date - k.declared_at::date) AS age_days
        FROM claims k JOIN policies p ON p.id = k.policy_id JOIN customers c ON c.id = k.customer_id
        """;

    private sealed record NewPolicy(string CustomerId, string Product, string? PolicyNumber, string? IntermediaryId, string StartDate, string EndDate,
        double PremiumAmount, string PremiumFrequency, double? InsuredAmount, string? LoanApplicationId = null);

    private static double RequireNumber(Body b, string name, double min, double max) =>
        b.OptionalNumber(name, min, max) ?? throw new BadRequest($"« {name} » est obligatoire.");

    private static string RequireDate(Body b, string name) =>
        b.OptionalDate(name) ?? throw new BadRequest($"« {name} » est obligatoire (AAAA-MM-JJ).");

    public static void Map(RouteGroupBuilder api, Db db)
    {
        string[] sellers = [Role.Agent, Role.Admin];
        string[] readers = [Role.Agent, Role.Claims, Role.Compliance, Role.Admin];

        // ---------- Intermédiaires ----------
        api.Get("/intermediaries", async r => await db.WithInstitution(r.P.InstitutionId, t => t.Query($"""
            SELECT i.id, i.code, i.name, i.kind, i.phone, i.email, i.commission_rate_pct::text AS commission_rate_pct, i.active,
                   count(p.id)::int AS policies,
                   coalesce(sum({AnnualSql}), 0)::text AS annual_premiums,
                   round(coalesce(sum({AnnualSql}), 0) * i.commission_rate_pct / 100, 2)::text AS estimated_commission
            FROM intermediaries i LEFT JOIN policies p ON p.intermediary_id = i.id AND p.status = 'ACTIVE'
            GROUP BY i.id ORDER BY i.name
            """))).Roles(readers);

        api.Post("/intermediaries", async r =>
        {
            var b = r.Body;
            var code = b.String("code", 20);
            var name = b.String("name", 200);
            var kind = b.Enum("kind", IntermediaryKinds);
            var phone = b.OptionalString("phone", 30);
            var email = b.OptionalString("email", 200);
            var rate = b.OptionalNumber("commissionRatePct", 0, 100);
            return await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                try
                {
                    return await t.One("""
                        INSERT INTO intermediaries (institution_id, code, name, kind, phone, email, commission_rate_pct)
                        VALUES ($1, upper($2), $3, $4, $5, $6, coalesce($7, 0)) RETURNING id, code, name, kind, phone, email, commission_rate_pct::text, active
                        """, r.P.InstitutionId, code, name, kind, phone, email, rate);
                }
                catch (Npgsql.PostgresException e) when (e.SqlState == "23505")
                {
                    throw new Conflict($"Le code {code.ToUpperInvariant()} est déjà utilisé.");
                }
            });
        }).Roles(Role.Admin);

        // ---------- Polices ----------
        api.Post("/policies", async r =>
        {
            var b = r.Body;
            var input = new NewPolicy(
                b.String("customerId", 64), b.Enum("product", Products), b.OptionalString("policyNumber", 40),
                b.OptionalString("intermediaryId", 64), RequireDate(b, "startDate"), RequireDate(b, "endDate"),
                RequireNumber(b, "premiumAmount", 0, 1e13), b.Enum("premiumFrequency", Frequencies), b.OptionalNumber("insuredAmount", 0, 1e15));
            return await CreatePolicy(db, r.P, input);
        }).Roles(sellers);

        api.Get("/policies", async r =>
        {
            var filter = r.Query("filter") ?? "active";
            if (!PolicyFilters.Contains(filter)) throw new BadRequest($"filter doit valoir : {string.Join(", ", PolicyFilters)}.");
            var where = new List<string>();
            var args = new List<object?>();
            if (filter == "active") where.Add("p.status = 'ACTIVE'");
            // Renouvellements : polices actives arrivant à échéance dans les 60 jours (ou déjà échues).
            if (filter == "renewals") where.Add("p.status = 'ACTIVE' AND p.end_date <= current_date + 60");
            if (filter == "premiums") where.Add("p.status = 'ACTIVE' AND p.premium_status <> 'UP_TO_DATE'");
            var customerId = r.Query("customerId");
            if (!string.IsNullOrEmpty(customerId))
            {
                if (!Ids.IsUuid(customerId)) return Array.Empty<object>();
                args.Add(customerId);
                where.Add($"p.customer_id = ${args.Count}");
            }
            var order = filter == "renewals" ? "p.end_date" : "p.created_at DESC";
            return await db.WithInstitution(r.P.InstitutionId, t => t.Query(
                $"{PolicySelect} {(where.Count > 0 ? "WHERE " + string.Join(" AND ", where) : "")} ORDER BY {order} LIMIT 500", [.. args]));
        }).Roles(readers);

        api.Get("/policies/{id}", async r => await db.WithInstitution(r.P.InstitutionId, t => LoadPolicy(t, r.Route("id")))).Roles(readers);

        // Renouvellement : nouvelle échéance, prime remise à jour.
        api.Post("/policies/{id}/renew", r =>
        {
            var endDate = RequireDate(r.Body, "endDate");
            return PolicyChange(db, r, async (t, pol) =>
            {
                if (string.CompareOrdinal(endDate, pol.Str("end_date")) <= 0)
                    throw new BadRequest("La nouvelle échéance doit être postérieure à l’échéance actuelle.");
                await t.Exec("UPDATE policies SET end_date = $2, premium_status = 'UP_TO_DATE', updated_at = now() WHERE id = $1", r.Route("id"), endDate);
                await Audit.Record(t, r.P.InstitutionId, r.P.Username, "RENEW", "policy", r.Route("id"), new { from = pol.Str("end_date"), to = endDate });
            });
        }).Roles(sellers);

        api.Post("/policies/{id}/premium-status", r =>
        {
            var status = r.Body.Enum("premiumStatus", PremiumStatuses);
            return PolicyChange(db, r, (t, _) => t.Exec("UPDATE policies SET premium_status = $2, updated_at = now() WHERE id = $1", r.Route("id"), status));
        }).Roles(sellers);

        api.Post("/policies/{id}/cancel", r =>
        {
            var reason = r.Body.String("reason", 1000);
            return PolicyChange(db, r, async (t, _) =>
            {
                await t.Exec("UPDATE policies SET status = 'CANCELLED', updated_at = now() WHERE id = $1", r.Route("id"));
                await Audit.Record(t, r.P.InstitutionId, r.P.Username, "CANCEL", "policy", r.Route("id"), new { reason });
            });
        }).Roles(Role.Admin);

        // ---------- Bancassurance ----------
        // Assurance emprunteur adossée à un crédit accordé : capital assuré = montant prêté, durée = durée du prêt.
        api.Post("/loan-applications/{id}/insurance", async r =>
        {
            var b = r.Body;
            var intermediaryId = b.OptionalString("intermediaryId", 64);
            var premium = RequireNumber(b, "premiumAmount", 0, 1e13);
            var frequency = b.Enum("premiumFrequency", Frequencies);
            var loanId = r.Route("id");
            if (!Ids.IsUuid(loanId)) throw new NotFound("Demande de crédit introuvable.");
            var loan = await db.WithInstitution(r.P.InstitutionId, t => t.One("""
                SELECT customer_id, amount::text AS amount, duration_months, status, coalesce(decided_at, now())::date::text AS start
                FROM loan_applications WHERE id = $1
                """, loanId)) ?? throw new NotFound("Demande de crédit introuvable.");
            if (loan.Str("status") is not ("APPROVED" or "SENT_TO_SIB")) throw new Conflict("Seul un crédit accordé peut être assuré.");
            var start = DateOnly.ParseExact(loan.Str("start"), "yyyy-MM-dd");
            var end = start.AddMonths(loan.Int("duration_months"));
            return await CreatePolicy(db, r.P, new NewPolicy(loan.Str("customer_id"), "LOAN_INSURANCE", null, intermediaryId,
                loan.Str("start"), end.ToString("yyyy-MM-dd"), premium, frequency,
                double.Parse(loan.Str("amount"), System.Globalization.CultureInfo.InvariantCulture), loanId));
        }).Roles(sellers);

        // Crédits accordés sans assurance emprunteur : la première opportunité de bancassurance.
        api.Get("/bancassurance/opportunities", async r => await db.WithInstitution(r.P.InstitutionId, t => t.Query($"""
            SELECT l.id, l.reference, l.customer_id, {Name} AS customer_name, l.product, l.amount::text AS amount, l.currency,
                   l.duration_months, l.decided_at
            FROM loan_applications l JOIN customers c ON c.id = l.customer_id
            WHERE l.status IN ('APPROVED', 'SENT_TO_SIB')
              AND NOT EXISTS (SELECT 1 FROM policies p WHERE p.loan_application_id = l.id AND p.status = 'ACTIVE')
            ORDER BY l.decided_at DESC LIMIT 200
            """))).Roles(Role.Agent, Role.Admin, Role.Compliance);

        // ---------- Sinistres ----------
        api.Post("/claims", async r =>
        {
            var b = r.Body;
            var policyId = b.String("policyId", 64);
            var occurredOn = RequireDate(b, "occurredOn");
            var description = b.String("description", 4000);
            var estimated = b.OptionalNumber("estimatedAmount", 0, 1e13);
            if (!Ids.IsUuid(policyId)) throw new BadRequest("Police inconnue.");
            if (string.CompareOrdinal(occurredOn, DateTime.UtcNow.ToString("yyyy-MM-dd")) > 0) throw new BadRequest("La date du sinistre ne peut pas être dans le futur.");
            return await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                var pol = await t.One("SELECT customer_id, status, start_date::text AS start_date, end_date::text AS end_date FROM policies WHERE id = $1", policyId)
                    ?? throw new BadRequest("Police inconnue.");
                if (pol.Str("status") != "ACTIVE") throw new Conflict("La police n’est pas en vigueur.");
                if (string.CompareOrdinal(occurredOn, pol.Str("start_date")) < 0 || string.CompareOrdinal(occurredOn, pol.Str("end_date")) > 0)
                    throw new Conflict($"Sinistre hors de la période de garantie (du {pol.Str("start_date")} au {pol.Str("end_date")}).");
                var id = (await t.One("""
                    INSERT INTO claims (institution_id, reference, policy_id, customer_id, occurred_on, description, estimated_amount, created_by)
                    VALUES ($1, 'SIN-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('claim_number_seq')::text, 6, '0'), $2, $3, $4, $5, $6, $7)
                    RETURNING id
                    """, r.P.InstitutionId, policyId, pol["customer_id"], occurredOn, description, estimated, r.P.Username))!.Str("id");
                await ClaimEvent(t, r.P, id, "DECLARED", null);
                return await LoadClaim(t, id);
            });
        }).Roles(Role.Agent, Role.Admin, Role.Claims);

        api.Get("/claims", async r =>
        {
            var filter = r.Query("filter") ?? "open";
            if (!ClaimFilters.Contains(filter)) throw new BadRequest($"filter doit valoir : {string.Join(", ", ClaimFilters)}.");
            var where = new List<string>();
            var args = new List<object?>();
            if (filter == "open") where.Add("k.status IN ('DECLARED', 'UNDER_REVIEW', 'ACCEPTED')");
            if (filter == "closed") where.Add("k.status IN ('REJECTED', 'SETTLED')");
            var customerId = r.Query("customerId");
            if (!string.IsNullOrEmpty(customerId))
            {
                if (!Ids.IsUuid(customerId)) return Array.Empty<object>();
                args.Add(customerId);
                where.Add($"k.customer_id = ${args.Count}");
            }
            return await db.WithInstitution(r.P.InstitutionId, t => t.Query(
                $"{ClaimSelect} {(where.Count > 0 ? "WHERE " + string.Join(" AND ", where) : "")} ORDER BY k.declared_at LIMIT 500", [.. args]));
        }).Roles(readers);

        api.Get("/claims/{id}", async r => await db.WithInstitution(r.P.InstitutionId, t => LoadClaim(t, r.Route("id")))).Roles(readers);

        api.Post("/claims/{id}/review", r => ClaimChange(db, r, ["DECLARED"], async t =>
        {
            await t.Exec("UPDATE claims SET status = 'UNDER_REVIEW' WHERE id = $1", r.Route("id"));
            await ClaimEvent(t, r.P, r.Route("id"), "UNDER_REVIEW", null);
        })).Roles(Role.Claims);

        api.Post("/claims/{id}/decision", r =>
        {
            var b = r.Body;
            var decision = b.Enum("decision", ["ACCEPTED", "REJECTED"]);
            var note = b.String("note", 4000);
            return ClaimChange(db, r, ["UNDER_REVIEW"], async t =>
            {
                await t.Exec("UPDATE claims SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1", r.Route("id"), decision, r.P.Username);
                await ClaimEvent(t, r.P, r.Route("id"), decision, note);
                await Audit.Record(t, r.P.InstitutionId, r.P.Username, decision, "claim", r.Route("id"));
            });
        }).Roles(Role.Claims);

        api.Post("/claims/{id}/settle", r =>
        {
            var b = r.Body;
            var amount = RequireNumber(b, "amount", 0, 1e13);
            var note = b.OptionalString("note", 2000);
            return ClaimChange(db, r, ["ACCEPTED"], async t =>
            {
                await t.Exec("UPDATE claims SET status = 'SETTLED', settled_amount = $2, settled_at = now() WHERE id = $1", r.Route("id"), amount);
                await ClaimEvent(t, r.P, r.Route("id"), "SETTLED", note);
                await Audit.Record(t, r.P.InstitutionId, r.P.Username, "SETTLE", "claim", r.Route("id"), new { amount });
            });
        }).Roles(Role.Claims);

        api.Post("/claims/{id}/notes", r =>
        {
            var text = r.Body.String("text", 4000);
            return ClaimChange(db, r, ["DECLARED", "UNDER_REVIEW", "ACCEPTED", "REJECTED", "SETTLED"], t => ClaimEvent(t, r.P, r.Route("id"), "NOTE", text));
        }).Roles(readers);
    }

    private static async Task<object?> CreatePolicy(Db db, Principal p, NewPolicy input)
    {
        if (!Ids.IsUuid(input.CustomerId)) throw new BadRequest("Client inconnu.");
        if (input.IntermediaryId is not null && !Ids.IsUuid(input.IntermediaryId)) throw new BadRequest("Intermédiaire inconnu.");
        if (string.CompareOrdinal(input.EndDate, input.StartDate) <= 0) throw new BadRequest("La date d’échéance doit suivre la date d’effet.");
        return await db.WithInstitution(p.InstitutionId, async t =>
        {
            if (await t.One("SELECT 1 FROM customers WHERE id = $1", input.CustomerId) is null) throw new BadRequest("Client inconnu.");
            if (input.IntermediaryId is not null && await t.One("SELECT 1 FROM intermediaries WHERE id = $1 AND active", input.IntermediaryId) is null)
                throw new BadRequest("Intermédiaire inconnu ou inactif.");
            try
            {
                var id = (await t.One("""
                    INSERT INTO policies (institution_id, policy_number, customer_id, product, intermediary_id, loan_application_id,
                      start_date, end_date, premium_amount, premium_frequency, insured_amount, created_by)
                    VALUES ($1, coalesce($2, 'POL-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('policy_number_seq')::text, 6, '0')),
                      $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id
                    """, p.InstitutionId, input.PolicyNumber, input.CustomerId, input.Product, input.IntermediaryId, input.LoanApplicationId,
                    input.StartDate, input.EndDate, input.PremiumAmount, input.PremiumFrequency, input.InsuredAmount, p.Username))!.Str("id");
                await Audit.Record(t, p.InstitutionId, p.Username, "CREATE", "policy", id);
                return (object?)await LoadPolicy(t, id);
            }
            catch (Npgsql.PostgresException e) when (e.SqlState == "23505")
            {
                throw new Conflict("Ce numéro de police ou cette assurance emprunteur existe déjà.");
            }
        });
    }

    private static async Task<object?> PolicyChange(Db db, Req r, Func<Tx, Row, Task> fn)
    {
        var id = r.Route("id");
        if (!Ids.IsUuid(id)) throw new NotFound("Police introuvable.");
        return await db.WithInstitution(r.P.InstitutionId, async t =>
        {
            var pol = await t.One("SELECT status, end_date::text AS end_date FROM policies WHERE id = $1 FOR UPDATE", id) ?? throw new NotFound("Police introuvable.");
            if (pol.Str("status") != "ACTIVE") throw new Conflict("Cette police n’est plus en vigueur.");
            await fn(t, pol);
            return (object?)await LoadPolicy(t, id);
        });
    }

    private static async Task<object?> ClaimChange(Db db, Req r, string[] allowed, Func<Tx, Task> fn)
    {
        var id = r.Route("id");
        if (!Ids.IsUuid(id)) throw new NotFound("Sinistre introuvable.");
        return await db.WithInstitution(r.P.InstitutionId, async t =>
        {
            var k = await t.One("SELECT status FROM claims WHERE id = $1 FOR UPDATE", id) ?? throw new NotFound("Sinistre introuvable.");
            if (!allowed.Contains(k.Str("status"))) throw new Conflict("Action impossible à ce stade du dossier.");
            await fn(t);
            return (object?)await LoadClaim(t, id);
        });
    }

    private static async Task<Row> LoadPolicy(Tx t, string id)
    {
        if (!Ids.IsUuid(id)) throw new NotFound("Police introuvable.");
        var policy = await t.One($"{PolicySelect} WHERE p.id = $1", id) ?? throw new NotFound("Police introuvable.");
        policy["claims"] = await t.Query($"{ClaimSelect} WHERE k.policy_id = $1 ORDER BY k.declared_at DESC", id);
        return policy;
    }

    private static async Task<Row> LoadClaim(Tx t, string id)
    {
        if (!Ids.IsUuid(id)) throw new NotFound("Sinistre introuvable.");
        var claim = await t.One($"{ClaimSelect} WHERE k.id = $1", id) ?? throw new NotFound("Sinistre introuvable.");
        claim["events"] = await t.Query("SELECT kind, text, actor, at FROM claim_events WHERE claim_id = $1 ORDER BY at, id", id);
        return claim;
    }

    private static Task<int> ClaimEvent(Tx t, Principal p, string id, string kind, string? text) =>
        t.Exec("INSERT INTO claim_events (institution_id, claim_id, kind, text, actor) VALUES ($1, $2, $3, $4, $5)", p.InstitutionId, id, kind, text, p.Username);
}
