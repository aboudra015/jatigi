using System.Security.Cryptography;
using System.Text.Json;
using Jatigi.Auth;
using Jatigi.Core;

namespace Jatigi.Imports;

/// Traite un fichier d'arrêté déjà enregistré : lecture, contrôle ligne par ligne, puis mise à jour idempotente.
/// Une ligne en erreur n'empêche pas les autres d'être importées.
public sealed class FileImporter(Db db, ILogger<FileImporter> log)
{
    /// Nombre maximal d'erreurs conservées par import (les compteurs restent exacts).
    private const int MaxStoredErrors = 200;
    public const string RunColumns = "id, connector, dataset, file_name, status, rows_total, rows_ok, rows_error, errors, requested_by, created_at, finished_at";

    public async Task<Row> ProcessRun(string institutionId, string runId, string filePath)
    {
        var run = await db.WithInstitution(institutionId, t =>
            t.One($"UPDATE import_runs SET status = 'RUNNING' WHERE id = $1 AND status = 'QUEUED' RETURNING {RunColumns}, created_at::text AS source_time", runId))
            ?? throw new InvalidOperationException($"Import {runId} introuvable ou déjà traité.");
        var dataset = run.Str("dataset");
        var sourceTime = run.Str("source_time");
        try
        {
            var mapping = Connectors.Find(run.Str("connector"))?.Datasets.GetValueOrDefault(dataset)
                ?? throw new FileFormatException($"Connecteur {run.Str("connector")} sans jeu de données {dataset}.");
            var parsed = Mapping.ParseFile(await File.ReadAllBytesAsync(filePath), mapping);

            return await db.WithInstitution(institutionId, async t =>
            {
                var errors = new List<RowError>(parsed.Errors);
                var ok = 0;
                foreach (var (line, value) in parsed.Rows)
                {
                    var problem = dataset == "customers" ? CheckCustomer(value) : null;
                    if (problem is not null)
                    {
                        errors.Add(new RowError(line, problem));
                        continue;
                    }
                    await t.Exec("SAVEPOINT row");
                    try
                    {
                        if (dataset == "customers") await UpsertCustomer(t, institutionId, value, sourceTime);
                        else if (dataset == "accounts") await UpsertAccount(t, institutionId, value, sourceTime);
                        else await UpsertArrear(t, institutionId, value, sourceTime);
                        await t.Exec("RELEASE SAVEPOINT row");
                        ok++;
                    }
                    catch (Exception e) when (e is RowException or Npgsql.PostgresException)
                    {
                        await t.Exec("ROLLBACK TO SAVEPOINT row");
                        errors.Add(new RowError(line, e is Npgsql.PostgresException pe ? pe.MessageText : e.Message));
                    }
                }
                errors.Sort((a, b) => a.Line.CompareTo(b.Line));
                // Le fichier des impayés est la liste complète du jour : un impayé absent est régularisé.
                // Par prudence, rien n'est régularisé si une ligne est en erreur (elle pourrait être l'absente).
                if (dataset == "arrears" && errors.Count == 0)
                    await t.Exec("UPDATE arrears SET status = 'SETTLED', settled_at = now() WHERE status <> 'SETTLED' AND source_updated_at < $1", sourceTime);
                var status = errors.Count > 0 ? "DONE_WITH_ERRORS" : "DONE";
                var stored = JsonSerializer.Serialize(errors.Take(MaxStoredErrors).Select(e => new { line = e.Line, message = e.Message }), Json.Options);
                var done = (await t.One($"""
                    UPDATE import_runs SET status = $2, rows_total = $3, rows_ok = $4, rows_error = $5, errors = $6, finished_at = now()
                    WHERE id = $1 RETURNING {RunColumns}
                    """, runId, status, parsed.Total, ok, errors.Count, stored))!;
                await Audit.Record(t, institutionId, run.Str("requested_by"), "IMPORT", dataset, runId,
                    new { connector = run.Str("connector"), file = run.Str("file_name"), total = parsed.Total, ok, errors = errors.Count });
                log.LogInformation("Import {Run} ({Dataset}) : {Ok}/{Total} lignes importées.", runId, dataset, ok, parsed.Total);
                return done;
            });
        }
        catch (Exception e)
        {
            var message = e is FileFormatException ? e.Message : $"Erreur technique : {e.Message}";
            log.LogError("Import {Run} en échec : {Message}", runId, message);
            return await db.WithInstitution(institutionId, async t => (await t.One(
                $"UPDATE import_runs SET status = 'FAILED', errors = $2, finished_at = now() WHERE id = $1 RETURNING {RunColumns}",
                runId, JsonSerializer.Serialize(new[] { new { line = 0, message } }, Json.Options)))!);
        }
    }

    private sealed class RowException(string m) : Exception(m);

    private static string? CheckCustomer(Dictionary<string, string?> v)
    {
        if (v["kind"] == "PERSON" && string.IsNullOrEmpty(v["last_name"])) return "Personne physique sans nom";
        if (v["kind"] == "COMPANY" && string.IsNullOrEmpty(v["company_name"])) return "Personne morale sans raison sociale";
        return null;
    }

    /// Ne remplace jamais une donnée plus récente par celle d'un arrêté plus ancien.
    /// Le statut KYC d'un client déjà revu par la conformité dans Jatigi n'est plus repris du SIB.
    private static Task UpsertCustomer(Tx t, string institutionId, Dictionary<string, string?> v, string sourceTime) => t.Exec("""
        INSERT INTO customers (institution_id, external_ref, kind, first_name, last_name, company_name, birth_date,
          phone, email, branch_code, segment, kyc_status, source_updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, coalesce($12, 'PENDING'), $13)
        ON CONFLICT (institution_id, external_ref) DO UPDATE SET
          kind = EXCLUDED.kind, first_name = EXCLUDED.first_name, last_name = EXCLUDED.last_name,
          company_name = EXCLUDED.company_name, birth_date = EXCLUDED.birth_date, phone = EXCLUDED.phone,
          email = EXCLUDED.email, branch_code = EXCLUDED.branch_code, segment = EXCLUDED.segment,
          kyc_status = CASE WHEN customers.kyc_reviewed_at IS NULL THEN EXCLUDED.kyc_status ELSE customers.kyc_status END,
          source_updated_at = EXCLUDED.source_updated_at, updated_at = now()
        WHERE customers.source_updated_at IS NULL OR customers.source_updated_at <= EXCLUDED.source_updated_at
        """, institutionId, v["external_ref"], v["kind"], v["first_name"], v["last_name"], v["company_name"], v["birth_date"],
        v["phone"], v["email"], v["branch_code"], v["segment"], v["kyc_status"], sourceTime);

    private static async Task UpsertAccount(Tx t, string institutionId, Dictionary<string, string?> v, string sourceTime)
    {
        var customer = await t.One("SELECT id FROM customers WHERE external_ref = $1", v["customer_ref"])
            ?? throw new RowException($"Client {v["customer_ref"]} inconnu : importer les clients avant les comptes");
        await t.Exec("""
            INSERT INTO accounts (institution_id, customer_id, external_ref, product_code, currency, balance, status, opened_at, source_updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            ON CONFLICT (institution_id, external_ref) DO UPDATE SET
              customer_id = EXCLUDED.customer_id, product_code = EXCLUDED.product_code, currency = EXCLUDED.currency,
              balance = EXCLUDED.balance, status = EXCLUDED.status, opened_at = EXCLUDED.opened_at,
              source_updated_at = EXCLUDED.source_updated_at, updated_at = now()
            WHERE accounts.source_updated_at IS NULL OR accounts.source_updated_at <= EXCLUDED.source_updated_at
            """, institutionId, customer["id"], v["external_ref"], v["product_code"], v["currency"] ?? "XOF", v["balance"], v["status"], v["opened_at"], sourceTime);
    }

    /// Impayé d'un compte : créé, mis à jour, ou rouvert s'il avait été régularisé.
    private static async Task UpsertArrear(Tx t, string institutionId, Dictionary<string, string?> v, string sourceTime)
    {
        var account = await t.One("SELECT id, customer_id FROM accounts WHERE external_ref = $1", v["account_ref"])
            ?? throw new RowException($"Compte {v["account_ref"]} inconnu : importer les comptes avant les impayés");
        await t.Exec("""
            INSERT INTO arrears (institution_id, account_id, customer_id, amount_due, currency, days_past_due, source_updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT (institution_id, account_id) DO UPDATE SET
              amount_due = EXCLUDED.amount_due, currency = EXCLUDED.currency, days_past_due = EXCLUDED.days_past_due,
              source_updated_at = EXCLUDED.source_updated_at,
              status = CASE WHEN arrears.status = 'SETTLED' THEN 'OPEN' ELSE arrears.status END,
              first_seen_at = CASE WHEN arrears.status = 'SETTLED' THEN now() ELSE arrears.first_seen_at END,
              settled_at = NULL
            WHERE arrears.source_updated_at <= EXCLUDED.source_updated_at
            """, institutionId, account["id"], account["customer_id"], v["amount_due"], v["currency"] ?? "XOF", v["days_past_due"], sourceTime);
    }
}

/// Dépôt d'un fichier d'arrêté et suivi des imports.
public sealed class ImportsService(AppConfig config, Db db, FileImporter importer)
{
    public static object ListConnectors() =>
        Connectors.All.Select(c => new { id = c.Id, label = c.Label, datasets = c.Datasets.Keys.ToArray() });

    /// Enregistre le fichier et lance son traitement. Un fichier déjà importé (même SHA-256) n'est pas retraité.
    public async Task<object> Submit(Principal p, string connectorId, string dataset, string? fileName, byte[]? content)
    {
        var connector = Connectors.Find(connectorId) ?? throw new NotFound($"Connecteur inconnu : {connectorId}");
        if (!Mapping.Datasets.Contains(dataset) || !connector.Datasets.ContainsKey(dataset))
            throw new BadRequest($"Jeu de données non pris en charge par {connectorId} : {dataset}");
        if (content is null || content.Length == 0) throw new BadRequest("Fichier manquant ou vide (champ « file »).");

        var sha256 = Convert.ToHexStringLower(SHA256.HashData(content));
        var (run, duplicate) = await db.WithInstitution(p.InstitutionId, async t =>
        {
            var inserted = await t.One($"""
                INSERT INTO import_runs (institution_id, connector, dataset, file_name, file_sha256, status, requested_by)
                VALUES ($1, $2, $3, $4, $5, 'QUEUED', $6)
                ON CONFLICT (institution_id, connector, dataset, file_sha256) DO NOTHING
                RETURNING {FileImporter.RunColumns}
                """, p.InstitutionId, connectorId, dataset, fileName, sha256, p.Username);
            if (inserted is not null) return (inserted, false);
            var existing = (await t.One($"SELECT {FileImporter.RunColumns} FROM import_runs WHERE connector = $1 AND dataset = $2 AND file_sha256 = $3",
                connectorId, dataset, sha256))!;
            return (existing, true);
        });
        if (duplicate) return new { duplicate, run };

        var dir = Path.Combine(config.ImportDir, p.InstitutionId);
        Directory.CreateDirectory(dir);
        var filePath = Path.Combine(dir, $"{run.Str("id")}.dat");
        await File.WriteAllBytesAsync(filePath, content);
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(filePath, UnixFileMode.UserRead | UnixFileMode.UserWrite);

        // Mode file : le travail reste en base (QUEUED) et la tâche de fond le prend ; sinon traitement immédiat.
        if (config.ImportMode == ImportMode.Queue) return new { duplicate, run };
        return new { duplicate, run = await importer.ProcessRun(p.InstitutionId, run.Str("id"), filePath) };
    }

    /// Derniers imports de l'institution, du plus récent au plus ancien (sans le détail des erreurs).
    public Task<List<Row>> List(Principal p, int limit = 50) => db.WithInstitution(p.InstitutionId, t => t.Query("""
        SELECT id, connector, dataset, file_name, status, rows_total, rows_ok, rows_error, requested_by, created_at, finished_at
        FROM import_runs ORDER BY created_at DESC LIMIT $1
        """, limit));

    public async Task<Row> Get(Principal p, string id)
    {
        if (!Ids.IsUuid(id)) throw new NotFound("Import introuvable.");
        return await db.WithInstitution(p.InstitutionId, t => t.One($"SELECT {FileImporter.RunColumns} FROM import_runs WHERE id = $1", id))
            ?? throw new NotFound("Import introuvable.");
    }

    public static void Map(RouteGroupBuilder api, ImportsService imports)
    {
        api.Get("/imports/connectors", _ => Task.FromResult<object?>(ListConnectors())).Roles(Role.Admin);
        api.Get("/imports", async r => await imports.List(r.P)).Roles(Role.Admin, Role.Compliance);

        // Dépôt d'un fichier d'arrêté. 202 : accepté (traitement en file ou déjà terminé en mode immédiat).
        api.MapPost("/imports/{connector}/{dataset}", async (HttpContext h, string connector, string dataset) =>
        {
            string? name = null;
            byte[]? bytes = null;
            if (h.Request.HasFormContentType)
            {
                var form = await h.Request.ReadFormAsync();
                var file = form.Files.GetFile("file");
                if (file is not null)
                {
                    name = file.FileName;
                    using var ms = new MemoryStream();
                    await file.CopyToAsync(ms);
                    bytes = ms.ToArray();
                }
            }
            return Results.Json(await imports.Submit(h.Principal(), connector, dataset, name, bytes), Json.Options, statusCode: 202);
        }).Roles(Role.Admin);

        api.Get("/imports/{id}", async r => await imports.Get(r.P, r.Route("id"))).Roles(Role.Admin, Role.Compliance);
    }
}

/// Mode file (IMPORT_MODE=queue) : la file est la table import_runs elle-même ; plusieurs instances se partagent le travail.
public sealed class ImportWorker(AppConfig config, Db db, FileImporter importer, ILogger<ImportWorker> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        if (config.ImportMode != ImportMode.Queue) return;
        log.LogInformation("File d’import active (PostgreSQL).");
        while (!stop.IsCancellationRequested)
        {
            try
            {
                foreach (var inst in await db.Query("SELECT id FROM institutions"))
                {
                    var id = inst.Str("id");
                    var queued = await db.WithInstitution(id, t => t.Query("SELECT id FROM import_runs WHERE status = 'QUEUED' ORDER BY created_at LIMIT 5"));
                    foreach (var run in queued)
                    {
                        var path = Path.Combine(config.ImportDir, id, $"{run.Str("id")}.dat");
                        if (File.Exists(path)) await importer.ProcessRun(id, run.Str("id"), path);
                    }
                }
            }
            catch (InvalidOperationException) { /* pris par une autre instance entre-temps */ }
            catch (Exception e) { log.LogError("File d’import : {Message}", e.Message); }
            try { await Task.Delay(TimeSpan.FromSeconds(5), stop); }
            catch (TaskCanceledException) { return; }
        }
    }
}
