using System.Text.RegularExpressions;
using Npgsql;

namespace Jatigi.Core;

/// Applique les migrations SQL dans l'ordre, une seule fois chacune, avec le rôle propriétaire du schéma.
/// Accorde ensuite au rôle applicatif les seuls droits dont l'API a besoin.
public static class Migrator
{
    private const string AppGrants = """
        GRANT USAGE ON SCHEMA public TO %ROLE%;
        GRANT SELECT ON institutions TO %ROLE%;
        GRANT SELECT, INSERT, UPDATE ON customers, accounts, import_runs TO %ROLE%;
        GRANT SELECT, INSERT ON audit_log TO %ROLE%;
        GRANT SELECT, INSERT ON kyc_reviews, complaint_events TO %ROLE%;
        GRANT SELECT, INSERT, UPDATE ON complaints TO %ROLE%;
        GRANT SELECT ON institution_settings TO %ROLE%;
        GRANT SELECT, INSERT, UPDATE ON interactions, opportunities TO %ROLE%;
        GRANT SELECT, INSERT, UPDATE ON loan_applications, loan_documents TO %ROLE%;
        GRANT SELECT, INSERT ON loan_events TO %ROLE%;
        GRANT SELECT, INSERT, UPDATE ON arrears, campaigns TO %ROLE%;
        GRANT SELECT, INSERT ON collection_actions TO %ROLE%;
        GRANT SELECT, INSERT, UPDATE ON campaign_recipients TO %ROLE%;
        GRANT SELECT, INSERT ON inbound_messages TO %ROLE%;
        GRANT SELECT, INSERT, UPDATE ON intermediaries, policies, claims TO %ROLE%;
        GRANT SELECT, INSERT ON claim_events TO %ROLE%;
        GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO %ROLE%;
        """;

    public static async Task<List<string>> Run(string adminUrl, string appRole, string migrationsDir, string? seedFile, Action<string> log)
    {
        if (!Regex.IsMatch(appRole, "^[a-z_][a-z0-9_]*$")) throw new ConfigException($"Nom de rôle invalide : {appRole}");
        await using var conn = new NpgsqlConnection(adminUrl);
        await conn.OpenAsync();
        async Task Exec(string sql, params object[] args)
        {
            await using var cmd = new NpgsqlCommand(sql, conn);
            foreach (var a in args) cmd.Parameters.Add(new NpgsqlParameter { Value = a });
            await cmd.ExecuteNonQueryAsync();
        }
        await Exec("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
        var done = new HashSet<string>();
        await using (var cmd = new NpgsqlCommand("SELECT name FROM schema_migrations", conn))
        await using (var r = await cmd.ExecuteReaderAsync())
            while (await r.ReadAsync()) done.Add(r.GetString(0));

        var applied = new List<string>();
        foreach (var path in Directory.GetFiles(migrationsDir, "*.sql").OrderBy(Path.GetFileName, StringComparer.Ordinal))
        {
            var file = Path.GetFileName(path);
            if (done.Contains(file)) continue;
            await using var tx = await conn.BeginTransactionAsync();
            try
            {
                await using (var cmd = new NpgsqlCommand(await File.ReadAllTextAsync(path), conn, tx)) await cmd.ExecuteNonQueryAsync();
                await using (var cmd = new NpgsqlCommand("INSERT INTO schema_migrations (name) VALUES ($1)", conn, tx))
                {
                    cmd.Parameters.Add(new NpgsqlParameter { Value = file });
                    await cmd.ExecuteNonQueryAsync();
                }
                await tx.CommitAsync();
            }
            catch (Exception e)
            {
                await tx.RollbackAsync();
                throw new InvalidOperationException($"Échec de la migration {file} : {e.Message}");
            }
            applied.Add(file);
            log($"Migration appliquée : {file}");
        }
        if (seedFile is not null)
        {
            // Données fictives de démonstration, rejouables sans doublon (ON CONFLICT DO NOTHING).
            await Exec(await File.ReadAllTextAsync(seedFile));
            log("Données de démonstration chargées.");
        }
        await using (var cmd = new NpgsqlCommand("SELECT 1 FROM pg_roles WHERE rolname = $1", conn))
        {
            cmd.Parameters.Add(new NpgsqlParameter { Value = appRole });
            if (await cmd.ExecuteScalarAsync() is not null)
            {
                await Exec(AppGrants.Replace("%ROLE%", appRole));
                log($"Droits accordés au rôle applicatif : {appRole}");
            }
            else log($"Attention : le rôle applicatif {appRole} n'existe pas, aucun droit accordé.");
        }
        return applied;
    }
}
