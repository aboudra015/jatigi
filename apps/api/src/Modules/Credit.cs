using System.Globalization;
using Jatigi.Auth;
using Jatigi.Core;

namespace Jatigi.Modules;

public sealed record DocumentSpec(string Kind, string Label, bool Required);

/// Règles métier du parcours crédit, sans base de données : testées unitairement.
public static class CreditRules
{
    public static readonly string[] Products = ["CONSUMER", "SALARY_ADVANCE", "SME", "CAMPAIGN", "MORTGAGE", "OTHER"];

    private static readonly DocumentSpec Id = new("ID", "Pièce d’identité en cours de validité", true);
    private static readonly DocumentSpec Income = new("INCOME", "Trois derniers bulletins de salaire", true);
    private static readonly DocumentSpec Employer = new("EMPLOYER", "Attestation de l’employeur ou domiciliation de salaire", true);
    private static readonly DocumentSpec Statements = new("STATEMENTS", "Relevés de compte des six derniers mois", true);
    private static readonly DocumentSpec Rccm = new("RCCM", "Registre du commerce (RCCM) et statuts", true);
    private static readonly DocumentSpec Financials = new("FINANCIALS", "États financiers ou cahier de recettes", true);
    private static readonly DocumentSpec Plan = new("PLAN", "Plan de financement ou devis", true);
    private static readonly DocumentSpec Collateral = new("COLLATERAL", "Garantie (titre foncier, caution, nantissement)", true);
    private static readonly DocumentSpec Title = new("TITLE", "Titre foncier ou acte de propriété", true);
    private static readonly DocumentSpec Insurance = new("INSURANCE", "Assurance décès-invalidité", false);

    public static readonly Dictionary<string, DocumentSpec[]> RequiredDocuments = new()
    {
        ["CONSUMER"] = [Id, Income, Employer, Insurance],
        ["SALARY_ADVANCE"] = [Id, Income],
        ["SME"] = [Id, Rccm, Financials, Statements, Plan, Collateral, Insurance],
        ["CAMPAIGN"] = [Id, Rccm, Statements, Plan],
        ["MORTGAGE"] = [Id, Income, Employer, Statements, Title, Insurance with { Required = true }],
        ["OTHER"] = [Id],
    };

    /// Mensualité d'un prêt amortissable à échéances constantes. Taux annuel en %, sans assurance ni frais.
    public static double MonthlyInstallment(double amount, int months, double annualRatePct)
    {
        var r = annualRatePct / 100 / 12;
        if (r == 0) return amount / months;
        return amount * r / (1 - Math.Pow(1 + r, -months));
    }

    /// Taux d'endettement après le nouveau prêt ; null si le revenu ou le taux manque.
    public static Dictionary<string, double>? DebtRatio(double amount, int durationMonths, double? annualRatePct, double? monthlyIncome, double existingMonthlyDebt)
    {
        if (annualRatePct is null || monthlyIncome is null or 0) return null;
        var installment = MonthlyInstallment(amount, durationMonths, annualRatePct.Value);
        return new() { ["installment"] = installment, ["ratio"] = (existingMonthlyDebt + installment) / monthlyIncome.Value };
    }
}

/// Parcours crédit : préparation par le chargé, analyse et décision par un analyste distinct, envoi au SIB.
public static class Credit
{
    public static readonly string[] Filters = ["open", "review", "decided", "all"];

    private static readonly Dictionary<string, string> StatusLabel = new()
    {
        ["DRAFT"] = "En préparation", ["SUBMITTED"] = "Transmise", ["IN_REVIEW"] = "En analyse", ["APPROVED"] = "Accordée",
        ["REJECTED"] = "Refusée", ["WITHDRAWN"] = "Abandonnée", ["SENT_TO_SIB"] = "Envoyée au SIB",
    };

    private const string Select = """
        SELECT l.id, l.reference, l.customer_id, l.opportunity_id, l.product, l.amount::text AS amount, l.currency,
               l.duration_months, l.annual_rate_pct::text AS annual_rate_pct, l.purpose, l.monthly_income::text AS monthly_income,
               l.existing_monthly_debt::text AS existing_monthly_debt, l.status, l.bic_consent_at, l.bic_consent_by,
               l.submitted_at, l.decided_at, l.decided_by, l.decision_note, l.sent_to_sib_at, l.created_by, l.created_at,
               c.external_ref AS customer_ref,
               CASE WHEN c.kind = 'COMPANY' THEN c.company_name ELSE concat_ws(' ', c.first_name, c.last_name) END AS customer_name
        FROM loan_applications l JOIN customers c ON c.id = l.customer_id
        """;

    public static void Map(RouteGroupBuilder api, Db db)
    {
        string[] preparers = [Role.Agent, Role.Admin];
        string[] readers = [Role.Agent, Role.Credit, Role.Compliance, Role.Admin];

        api.Post("/loan-applications", async r =>
        {
            var b = r.Body;
            var duration = b.OptionalNumber("durationMonths", 1, 360);
            var amount = b.OptionalNumber("amount", 1, 1e13);
            if (duration is null || duration != Math.Floor(duration.Value)) throw new BadRequest("« durationMonths » est obligatoire (nombre entier de mois).");
            if (amount is null) throw new BadRequest("« amount » est obligatoire.");
            var customerId = b.String("customerId", 64);
            var opportunityId = b.OptionalString("opportunityId", 64);
            var product = b.Enum("product", CreditRules.Products);
            var rate = b.OptionalNumber("annualRatePct", 0, 100);
            var purpose = b.String("purpose", 2000);
            var income = b.OptionalNumber("monthlyIncome", 0, 1e13);
            var debt = b.OptionalNumber("existingMonthlyDebt", 0, 1e13) ?? 0;
            if (!Ids.IsUuid(customerId)) throw new BadRequest("Client inconnu.");
            if (opportunityId is not null && !Ids.IsUuid(opportunityId)) throw new BadRequest("Opportunité inconnue.");
            return await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                if (await t.One("SELECT 1 FROM customers WHERE id = $1", customerId) is null) throw new BadRequest("Client inconnu.");
                if (opportunityId is not null && await t.One("SELECT 1 FROM opportunities WHERE id = $1 AND customer_id = $2", opportunityId, customerId) is null)
                    throw new BadRequest("Opportunité inconnue pour ce client.");
                var id = (await t.One("""
                    INSERT INTO loan_applications (institution_id, reference, customer_id, opportunity_id, product, amount, duration_months,
                      annual_rate_pct, purpose, monthly_income, existing_monthly_debt, created_by)
                    VALUES ($1, 'CRD-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('loan_number_seq')::text, 6, '0'),
                      $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id
                    """, r.P.InstitutionId, customerId, opportunityId, product, amount, (int)duration.Value, rate, purpose, income, debt, r.P.Username))!.Str("id");
                foreach (var d in CreditRules.RequiredDocuments[product])
                    await t.Exec("INSERT INTO loan_documents (institution_id, application_id, kind, label, required) VALUES ($1, $2, $3, $4, $5)",
                        r.P.InstitutionId, id, d.Kind, d.Label, d.Required);
                await Event(t, r.P, id, "CREATED", null);
                return await Load(t, id);
            });
        }).Roles(preparers);

        api.Get("/loan-applications", async r =>
        {
            var filter = r.Query("filter") ?? "open";
            if (!Filters.Contains(filter)) throw new BadRequest($"filter doit valoir : {string.Join(", ", Filters)}.");
            var where = new List<string>();
            var args = new List<object?>();
            if (filter == "open") where.Add("l.status IN ('DRAFT', 'SUBMITTED', 'IN_REVIEW')");
            if (filter == "review") where.Add("l.status IN ('SUBMITTED', 'IN_REVIEW')");
            if (filter == "decided") where.Add("l.status IN ('APPROVED', 'REJECTED', 'SENT_TO_SIB')");
            var customerId = r.Query("customerId");
            if (!string.IsNullOrEmpty(customerId))
            {
                if (!Ids.IsUuid(customerId)) return Array.Empty<object>();
                args.Add(customerId);
                where.Add($"l.customer_id = ${args.Count}");
            }
            return await db.WithInstitution(r.P.InstitutionId, t => t.Query(
                $"{Select} {(where.Count > 0 ? "WHERE " + string.Join(" AND ", where) : "")} ORDER BY l.created_at DESC LIMIT 500", [.. args]));
        }).Roles(readers);

        // Crédits accordés à mettre en place dans le SIB ; un dossier n'est jamais exporté deux fois.
        api.Post("/loan-applications/sib-export", async r =>
        {
            var (count, csv) = await db.WithInstitution(r.P.InstitutionId, async t =>
            {
                var rows = await t.Query($"{Select} WHERE l.status = 'APPROVED' ORDER BY l.decided_at FOR UPDATE OF l");
                const string header = "REFERENCE;CLI_NUM;PRODUIT;MONTANT;DEVISE;DUREE_MOIS;TAUX_ANNUEL;DATE_DECISION;DECIDEUR";
                var lines = rows.Select(x => string.Join(';', new object?[]
                {
                    x["reference"], x["customer_ref"], x["product"], x["amount"], x["currency"], x["duration_months"],
                    x["annual_rate_pct"] ?? "", x.Str("decided_at")[..10], x["decided_by"],
                }.Select(v => Convert.ToString(v, CultureInfo.InvariantCulture))));
                foreach (var x in rows)
                {
                    await t.Exec("UPDATE loan_applications SET status = 'SENT_TO_SIB', sent_to_sib_at = now(), updated_at = now() WHERE id = $1", x["id"]);
                    await Event(t, r.P, x.Str("id"), "SENT_TO_SIB", null);
                }
                if (rows.Count > 0)
                    await Audit.Record(t, r.P.InstitutionId, r.P.Username, "EXPORT_SIB", "loan_application", null, new { count = rows.Count });
                return (rows.Count, string.Join("\r\n", new[] { header }.Concat(lines)) + "\r\n");
            });
            return new RawResult("text/csv; charset=utf-8", csv, 200, $"credits_accordes_{DateTime.UtcNow:yyyy-MM-dd}.csv",
                new Dictionary<string, string> { ["X-Jatigi-Count"] = count.ToString(CultureInfo.InvariantCulture) });
        }).Roles(Role.Admin);

        api.Get("/loan-applications/{id}", async r => await db.WithInstitution(r.P.InstitutionId, t => Load(t, r.Route("id")))).Roles(readers);

        // Consentement du client à la consultation et au partage avec le Bureau d'information sur le crédit.
        api.Post("/loan-applications/{id}/bic-consent", r => Transition(db, r, ["DRAFT"], async (t, _) =>
        {
            await t.Exec("UPDATE loan_applications SET bic_consent_at = now(), bic_consent_by = $2, updated_at = now() WHERE id = $1", r.Route("id"), r.P.Username);
            await Event(t, r.P, r.Route("id"), "BIC_CONSENT", null);
        })).Roles(preparers);

        api.Post("/loan-applications/{id}/documents/{kind}/received", r => Transition(db, r, ["DRAFT", "SUBMITTED", "IN_REVIEW"], async (t, _) =>
        {
            var doc = await t.One("""
                UPDATE loan_documents SET received_at = now(), received_by = $3
                WHERE application_id = $1 AND kind = $2 AND received_at IS NULL RETURNING label
                """, r.Route("id"), r.Route("kind"), r.P.Username) ?? throw new BadRequest("Pièce inconnue ou déjà reçue.");
            await Event(t, r.P, r.Route("id"), "DOCUMENT", doc.Str("label"));
        })).Roles(Role.Agent, Role.Admin, Role.Credit);

        // Transmission à l'analyse : consentement BIC et toutes les pièces obligatoires exigés.
        api.Post("/loan-applications/{id}/submit", r => Transition(db, r, ["DRAFT"], async (t, app) =>
        {
            if (app["bic_consent_at"] is null)
                throw new Conflict("Recueillez d’abord le consentement du client pour le Bureau d’information sur le crédit.");
            var missing = (await t.Query("SELECT label FROM loan_documents WHERE application_id = $1 AND required AND received_at IS NULL ORDER BY label", r.Route("id")))
                .Select(x => x.Str("label")).ToList();
            if (missing.Count > 0) throw new Conflict($"Pièces manquantes : {string.Join(" ; ", missing)}.");
            await t.Exec("UPDATE loan_applications SET status = 'SUBMITTED', submitted_at = now(), updated_at = now() WHERE id = $1", r.Route("id"));
            await Event(t, r.P, r.Route("id"), "SUBMITTED", null);
        })).Roles(preparers);

        api.Post("/loan-applications/{id}/review", r => Transition(db, r, ["SUBMITTED"], async (t, _) =>
        {
            await t.Exec("UPDATE loan_applications SET status = 'IN_REVIEW', updated_at = now() WHERE id = $1", r.Route("id"));
            await Event(t, r.P, r.Route("id"), "IN_REVIEW", null);
        })).Roles(Role.Credit);

        // Décision par un analyste qui n'a pas monté le dossier (règle des quatre yeux).
        api.Post("/loan-applications/{id}/decision", r =>
        {
            var b = r.Body;
            var decision = b.Enum("decision", ["APPROVED", "REJECTED"]);
            var note = b.String("note", 4000);
            return Transition(db, r, ["IN_REVIEW"], async (t, app) =>
            {
                if (app.Str("created_by") == r.P.Username) throw new Forbidden("Vous avez monté ce dossier : un autre analyste doit le décider.");
                await t.Exec("UPDATE loan_applications SET status = $2, decided_at = now(), decided_by = $3, decision_note = $4, updated_at = now() WHERE id = $1",
                    r.Route("id"), decision, r.P.Username, note);
                await Event(t, r.P, r.Route("id"), decision, note);
                await Audit.Record(t, r.P.InstitutionId, r.P.Username, decision, "loan_application", r.Route("id"));
                if (decision == "APPROVED" && app["opportunity_id"] is not null)
                    await t.Exec("UPDATE opportunities SET stage = 'WON', closed_at = now(), updated_at = now() WHERE id = $1 AND stage NOT IN ('WON', 'LOST')",
                        app["opportunity_id"]);
            });
        }).Roles(Role.Credit);

        api.Post("/loan-applications/{id}/withdraw", r =>
        {
            var reason = r.Body.String("reason", 1000);
            return Transition(db, r, ["DRAFT", "SUBMITTED", "IN_REVIEW"], async (t, _) =>
            {
                await t.Exec("UPDATE loan_applications SET status = 'WITHDRAWN', updated_at = now() WHERE id = $1", r.Route("id"));
                await Event(t, r.P, r.Route("id"), "WITHDRAWN", reason);
            });
        }).Roles(preparers);
    }

    private static async Task<object?> Transition(Db db, Req r, string[] allowed, Func<Tx, Row, Task> fn)
    {
        var id = r.Route("id");
        if (!Ids.IsUuid(id)) throw new NotFound("Demande introuvable.");
        return await db.WithInstitution(r.P.InstitutionId, async t =>
        {
            var app = await t.One("SELECT status, created_by, bic_consent_at, opportunity_id FROM loan_applications WHERE id = $1 FOR UPDATE", id)
                ?? throw new NotFound("Demande introuvable.");
            if (!allowed.Contains(app.Str("status")))
                throw new Conflict($"Action impossible : la demande est au statut « {StatusLabel[app.Str("status")]} ».");
            await fn(t, app);
            return (object?)await Load(t, id);
        });
    }

    private static async Task<Row> Load(Tx t, string id)
    {
        if (!Ids.IsUuid(id)) throw new NotFound("Demande introuvable.");
        var app = await t.One($"{Select} WHERE l.id = $1", id) ?? throw new NotFound("Demande introuvable.");
        app["documents"] = await t.Query("SELECT kind, label, required, received_at, received_by FROM loan_documents WHERE application_id = $1 ORDER BY required DESC, label", id);
        app["events"] = await t.Query("SELECT kind, text, actor, at FROM loan_events WHERE application_id = $1 ORDER BY at, id", id);
        static double? D(object? v) => v is null ? null : double.Parse((string)v, CultureInfo.InvariantCulture);
        app["analysis"] = CreditRules.DebtRatio(D(app["amount"])!.Value, app.Int("duration_months"), D(app["annual_rate_pct"]), D(app["monthly_income"]), D(app["existing_monthly_debt"])!.Value);
        return app;
    }

    private static Task<int> Event(Tx t, Principal p, string id, string kind, string? text) =>
        t.Exec("INSERT INTO loan_events (institution_id, application_id, kind, text, actor) VALUES ($1, $2, $3, $4, $5)",
            p.InstitutionId, id, kind, text, p.Username);
}
