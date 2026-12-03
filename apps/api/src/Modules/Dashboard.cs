using System.Globalization;
using Jatigi.Auth;
using Jatigi.Core;

namespace Jatigi.Modules;

/// Tableau de pilotage de la direction : un instantané par domaine, filtrable par agence, toujours sous la RLS.
public static class Dashboard
{
    private const string Branch = "coalesce(nullif(c.branch_code, ''), '—')";

    /// Taux en pourcentage arrondi à une décimale, ou null si le dénominateur est nul.
    public static double? Rate(double part, double total) =>
        total > 0 ? Math.Round(part / total * 1000, MidpointRounding.AwayFromZero) / 10 : null;

    public static void Map(RouteGroupBuilder api, Db db)
    {
        api.Get("/dashboard", async r =>
        {
            var branch = r.Http.Request.Query.ContainsKey("branch") ? r.Query("branch") ?? "" : null;
            if (branch is not null && (branch.Length == 0 || branch.Length > 40)) throw new BadRequest("Code agence invalide.");
            return await db.WithInstitution(r.P.InstitutionId, t => Overview(t, branch));
        }).Roles(Role.Admin, Role.Compliance);

        api.Get("/dashboard/branches", async r => await db.WithInstitution(r.P.InstitutionId, async t =>
            (await t.Query($"SELECT DISTINCT {Branch} AS b FROM customers c ORDER BY 1")).Select(x => x.Str("b")).ToList()))
            .Roles(Role.Admin, Role.Compliance);
    }

    private static async Task<object?> Overview(Tx t, string? branch)
    {
        object?[] args = branch is null ? [] : [branch];
        var cf = branch is null ? "true" : $"{Branch} = $1";
        async Task<Row> One(string sql) => (await t.One(sql, args))!;

        var customers = await One($"""
            SELECT count(*)::int AS total,
                   count(*) FILTER (WHERE c.created_at >= now() - interval '30 days')::int AS new_30d,
                   count(*) FILTER (WHERE c.kyc_status <> 'VALID' OR c.kyc_next_review_on < current_date)::int AS kyc_to_review,
                   count(*) FILTER (WHERE c.risk_level = 'HIGH')::int AS high_risk,
                   count(*) FILTER (WHERE c.marketing_opt_in)::int AS opted_in,
                   (SELECT coalesce(sum(a.balance), 0) FROM accounts a JOIN customers c ON c.id = a.customer_id
                     WHERE a.status <> 'CLOSED' AND a.balance > 0 AND {cf})::text AS deposits
            FROM customers c WHERE {cf}
            """);

        var sales = await One($"""
            SELECT count(*) FILTER (WHERE o.stage IN ('LEAD', 'QUALIFIED', 'PROPOSAL'))::int AS open,
                   coalesce(sum(o.amount) FILTER (WHERE o.stage IN ('LEAD', 'QUALIFIED', 'PROPOSAL')), 0)::text AS pipeline,
                   count(*) FILTER (WHERE o.stage = 'WON' AND o.closed_at >= date_trunc('month', now()))::int AS won_month,
                   coalesce(sum(o.amount) FILTER (WHERE o.stage = 'WON' AND o.closed_at >= date_trunc('month', now())), 0)::text AS won_month_amount,
                   count(*) FILTER (WHERE o.stage = 'WON' AND o.closed_at >= now() - interval '90 days')::int AS won_90d,
                   count(*) FILTER (WHERE o.stage = 'LOST' AND o.closed_at >= now() - interval '90 days')::int AS lost_90d
            FROM opportunities o JOIN customers c ON c.id = o.customer_id WHERE {cf}
            """);

        var credit = await One($"""
            SELECT count(*) FILTER (WHERE l.status IN ('SUBMITTED', 'IN_REVIEW'))::int AS in_review,
                   count(*) FILTER (WHERE l.status IN ('APPROVED', 'SENT_TO_SIB') AND l.decided_at >= date_trunc('month', now()))::int AS approved_month,
                   coalesce(sum(l.amount) FILTER (WHERE l.status IN ('APPROVED', 'SENT_TO_SIB') AND l.decided_at >= date_trunc('month', now())), 0)::text AS approved_month_amount,
                   count(*) FILTER (WHERE l.status = 'REJECTED' AND l.decided_at >= now() - interval '90 days')::int AS rejected_90d,
                   count(*) FILTER (WHERE l.status IN ('APPROVED', 'SENT_TO_SIB') AND l.decided_at >= now() - interval '90 days')::int AS approved_90d,
                   round(avg(extract(epoch FROM l.decided_at - l.submitted_at) / 86400)
                     FILTER (WHERE l.decided_at >= now() - interval '90 days' AND l.submitted_at IS NOT NULL)::numeric, 1)::text AS decision_days
            FROM loan_applications l JOIN customers c ON c.id = l.customer_id WHERE {cf}
            """);

        var arrearsRows = await t.Query($"""
            SELECT CASE WHEN r.days_past_due <= 30 THEN '1-30' WHEN r.days_past_due <= 60 THEN '31-60'
                        WHEN r.days_past_due <= 90 THEN '61-90' ELSE '90+' END AS bucket,
                   count(*)::int AS count, sum(r.amount_due)::text AS amount
            FROM arrears r JOIN customers c ON c.id = r.customer_id
            WHERE r.status <> 'SETTLED' AND {cf} GROUP BY 1 ORDER BY min(r.days_past_due)
            """, args);
        var arrearsExtra = await One($"""
            SELECT count(*) FILTER (WHERE r.status = 'PROMISE' AND r.promise_date < current_date)::int AS broken_promises,
                   count(*) FILTER (WHERE r.status = 'ESCALATED')::int AS escalated,
                   count(*) FILTER (WHERE r.status = 'SETTLED' AND r.settled_at >= date_trunc('month', now()))::int AS settled_month
            FROM arrears r JOIN customers c ON c.id = r.customer_id WHERE {cf}
            """);
        var buckets = Collections.Buckets.Select(b => arrearsRows.FirstOrDefault(x => x.Str("bucket") == b)
            ?? new Row { ["bucket"] = b, ["count"] = 0, ["amount"] = "0" }).ToList();

        var insurance = await One($"""
            SELECT count(*) FILTER (WHERE p.status = 'ACTIVE')::int AS active,
                   coalesce(sum({Insurance.AnnualSql}) FILTER (WHERE p.status = 'ACTIVE'), 0)::text AS annual_premiums,
                   count(*) FILTER (WHERE p.status = 'ACTIVE' AND p.premium_status <> 'UP_TO_DATE')::int AS premiums_due,
                   count(*) FILTER (WHERE p.status = 'ACTIVE' AND p.end_date <= current_date + 60)::int AS renewals_60d,
                   count(*) FILTER (WHERE p.status = 'ACTIVE' AND p.product = 'LOAN_INSURANCE')::int AS loan_insurance,
                   (SELECT count(*) FROM loan_applications l JOIN customers c ON c.id = l.customer_id
                     WHERE l.status IN ('APPROVED', 'SENT_TO_SIB') AND {cf}
                       AND NOT EXISTS (SELECT 1 FROM policies q WHERE q.loan_application_id = l.id AND q.status = 'ACTIVE'))::int AS uninsured_loans
            FROM policies p JOIN customers c ON c.id = p.customer_id WHERE {cf}
            """);
        var claims = await One($"""
            SELECT count(*) FILTER (WHERE k.status IN ('DECLARED', 'UNDER_REVIEW', 'ACCEPTED'))::int AS open,
                   round(avg(current_date - k.declared_at::date) FILTER (WHERE k.status IN ('DECLARED', 'UNDER_REVIEW', 'ACCEPTED'))::numeric, 0)::int AS open_age_days,
                   coalesce(sum(k.settled_amount) FILTER (WHERE k.settled_at >= date_trunc('year', now())), 0)::text AS settled_year
            FROM claims k JOIN customers c ON c.id = k.customer_id WHERE {cf}
            """);

        var complaints = await One($"""
            SELECT count(*) FILTER (WHERE k.status IN ('NEW', 'ACKNOWLEDGED'))::int AS open,
                   count(*) FILTER (WHERE k.status IN ('NEW', 'ACKNOWLEDGED') AND k.response_due_at < now())::int AS overdue,
                   count(*) FILTER (WHERE k.status = 'NEW' AND k.ack_due_at < now())::int AS ack_overdue,
                   count(*) FILTER (WHERE k.closed_at >= now() - interval '90 days')::int AS closed_90d,
                   count(*) FILTER (WHERE k.closed_at >= now() - interval '90 days' AND k.closed_at <= k.response_due_at)::int AS closed_in_time_90d
            FROM complaints k JOIN customers c ON c.id = k.customer_id WHERE {cf}
            """);

        var branches = branch is null ? await Branches(t) : [];
        static double N(object? v) => double.Parse(Convert.ToString(v, CultureInfo.InvariantCulture)!, CultureInfo.InvariantCulture);

        sales["win_rate_90d"] = Rate(sales.Int("won_90d"), sales.Int("won_90d") + sales.Int("lost_90d"));
        credit["approval_rate_90d"] = Rate(credit.Int("approved_90d"), credit.Int("approved_90d") + credit.Int("rejected_90d"));
        var collections = new Row
        {
            ["buckets"] = buckets,
            ["count"] = buckets.Sum(b => b.Int("count")),
            ["amount"] = buckets.Sum(b => N(b["amount"])).ToString("F2", CultureInfo.InvariantCulture),
        };
        foreach (var (k, v) in arrearsExtra) collections[k] = v;
        var ins = new Row();
        foreach (var (k, v) in insurance) ins[k] = v;
        foreach (var (k, v) in claims) ins[k] = v;
        // Sinistralité simplifiée : indemnités réglées dans l'année rapportées aux primes annuelles en vigueur.
        ins["loss_ratio"] = Rate(N(claims["settled_year"]), N(insurance["annual_premiums"]));
        complaints["in_time_rate_90d"] = Rate(complaints.Int("closed_in_time_90d"), complaints.Int("closed_90d"));

        return new Dictionary<string, object?>
        {
            ["branch"] = branch,
            ["generatedAt"] = Sql.Iso(DateTime.UtcNow),
            ["customers"] = customers,
            ["sales"] = sales,
            ["credit"] = credit,
            ["collections"] = collections,
            ["insurance"] = ins,
            ["complaints"] = complaints,
            ["branches"] = branches,
        };
    }

    /// Comparatif des agences, une ligne par code agence (les clients sans agence sont regroupés).
    private static Task<List<Row>> Branches(Tx t) => t.Query($"""
        WITH cust AS (SELECT c.id, {Branch} AS branch FROM customers c)
        SELECT cust.branch,
               count(*)::int AS customers,
               coalesce(sum((SELECT sum(a.balance) FROM accounts a WHERE a.customer_id = cust.id AND a.status <> 'CLOSED' AND a.balance > 0)), 0)::text AS deposits,
               coalesce(sum((SELECT sum(o.amount) FROM opportunities o WHERE o.customer_id = cust.id AND o.stage IN ('LEAD', 'QUALIFIED', 'PROPOSAL'))), 0)::text AS pipeline,
               coalesce(sum((SELECT sum(l.amount) FROM loan_applications l WHERE l.customer_id = cust.id AND l.status IN ('APPROVED', 'SENT_TO_SIB')
                                AND l.decided_at >= date_trunc('year', now()))), 0)::text AS loans_approved,
               coalesce(sum((SELECT sum(r.amount_due) FROM arrears r WHERE r.customer_id = cust.id AND r.status <> 'SETTLED')), 0)::text AS arrears,
               coalesce(sum((SELECT count(*) FROM policies p WHERE p.customer_id = cust.id AND p.status = 'ACTIVE')), 0)::int AS policies,
               coalesce(sum((SELECT count(*) FROM complaints k WHERE k.customer_id = cust.id AND k.status IN ('NEW', 'ACKNOWLEDGED'))), 0)::int AS open_complaints
        FROM cust GROUP BY cust.branch ORDER BY count(*) DESC, cust.branch
        """);
}
