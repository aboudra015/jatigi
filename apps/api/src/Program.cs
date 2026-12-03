using System.Text.Json;
using Jatigi.Auth;
using Jatigi.Core;
using Jatigi.Imports;
using Jatigi.Messaging;
using Jatigi.Modules;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Http.Features;
using Npgsql;

namespace Jatigi;

public static class Program
{
    public const string Version = "0.9.0";

    public static async Task<int> Main(string[] args)
    {
        try
        {
            return args.FirstOrDefault() switch
            {
                "migrate" => await Migrate(),
                "import" => await ImportCli(args[1..]),
                _ => await Serve(args),
            };
        }
        catch (ConfigException e)
        {
            Console.Error.WriteLine(e.Message);
            return 1;
        }
    }

    /// Migrations, puis données de démonstration si SEED_DEMO=true.
    private static async Task<int> Migrate()
    {
        var url = Environment.GetEnvironmentVariable("DATABASE_ADMIN_URL") ?? throw new ConfigException("DATABASE_ADMIN_URL est obligatoire.");
        var dir = Environment.GetEnvironmentVariable("MIGRATIONS_DIR") ?? Path.Combine(AppContext.BaseDirectory, "migrations");
        var seed = Environment.GetEnvironmentVariable("SEED_DEMO") == "true"
            ? Environment.GetEnvironmentVariable("SEED_FILE") ?? Path.Combine(AppContext.BaseDirectory, "seeds", "demo.sql")
            : null;
        await Migrator.Run(Npgsql(url), Environment.GetEnvironmentVariable("APP_DB_ROLE") ?? "jatigi_app", dir, seed, Console.WriteLine);
        return 0;
    }

    /// Import d'un fichier d'arrêté en ligne de commande (palier Essentiel : tâche planifiée après le dépôt SFTP).
    ///   Jatigi.Api import --institution BOA-ML --connector amplitude-exemple --dataset customers --file CLIENTS_20261201.csv
    private static async Task<int> ImportCli(string[] args)
    {
        string Arg(string name)
        {
            var i = Array.IndexOf(args, $"--{name}");
            return i >= 0 && i + 1 < args.Length ? args[i + 1] : throw new ConfigException($"Argument manquant : --{name}");
        }
        var (code, connector, dataset, file) = (Arg("institution"), Arg("connector"), Arg("dataset"), Arg("file"));
        var env = Environment.GetEnvironmentVariables().Cast<System.Collections.DictionaryEntry>().ToDictionary(e => (string)e.Key, e => (string?)e.Value);
        // L'outil n'authentifie personne (accès réservé à l'exploitation) : la configuration d'auth n'est pas utilisée.
        env.TryAdd("KEYCLOAK_ISSUER", "http://non-utilise");
        env["AUTH_MODE"] = "keycloak";
        env["IMPORT_MODE"] = "inline";
        var config = AppConfig.Load(env);
        await using var source = NpgsqlDataSource.Create(Npgsql(config.DatabaseUrl));
        var db = new Db(source);
        using var loggers = LoggerFactory.Create(b => b.AddSimpleConsole(o => o.SingleLine = true));
        var inst = (await db.Query("SELECT id FROM institutions WHERE code = $1", code)).FirstOrDefault()
            ?? throw new ConfigException($"Institution inconnue : {code}");
        var p = new Principal("cli", "import-cli", inst.Str("id"), code, []);
        var service = new ImportsService(config, db, new FileImporter(db, loggers.CreateLogger<FileImporter>()));
        var result = JsonSerializer.SerializeToNode(await service.Submit(p, connector, dataset, Path.GetFileName(file), await File.ReadAllBytesAsync(file)), Json.Options)!;
        var run = result["run"]!;
        Console.WriteLine(result["duplicate"]!.GetValue<bool>()
            ? $"Fichier déjà importé (import {run["id"]}, statut {run["status"]})."
            : $"Import {run["id"]} : {run["status"]}, {run["rows_ok"]}/{run["rows_total"]} lignes, {run["rows_error"]} erreur(s).");
        foreach (var e in (run["errors"]?.AsArray() ?? []).Take(20)) Console.WriteLine($"  ligne {e!["line"]} : {e["message"]}");
        return run["status"]!.GetValue<string>() == "FAILED" ? 1 : 0;
    }

    /// Accepte les adresses postgres:// (Render, Docker) comme les chaînes Npgsql classiques.
    public static string Npgsql(string url)
    {
        if (!url.StartsWith("postgres://", StringComparison.Ordinal) && !url.StartsWith("postgresql://", StringComparison.Ordinal)) return url;
        var uri = new Uri(url);
        var userInfo = uri.UserInfo.Split(':', 2);
        var b = new NpgsqlConnectionStringBuilder
        {
            Host = uri.Host,
            Port = uri.IsDefaultPort || uri.Port < 0 ? 5432 : uri.Port,
            Database = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/')),
            Username = Uri.UnescapeDataString(userInfo[0]),
            Password = userInfo.Length > 1 ? Uri.UnescapeDataString(userInfo[1]) : null,
            MaxPoolSize = 10,
        };
        var query = System.Web.HttpUtility.ParseQueryString(uri.Query);
        if (query["sslmode"] is { } ssl && Enum.TryParse<SslMode>(ssl.Replace("-", ""), true, out var mode)) b.SslMode = mode;
        return b.ConnectionString;
    }

    public static WebApplication Build(string[] args, AppConfig config, Func<IServiceProvider, IMessageGateway>? gateway = null)
    {
        var builder = WebApplication.CreateSlimBuilder(args);
        builder.WebHost.UseUrls($"http://0.0.0.0:{config.Port}");
        builder.WebHost.ConfigureKestrel(k => k.Limits.MaxRequestBodySize = config.MaxUploadBytes + 1024 * 1024);
        builder.Services.Configure<FormOptions>(o => o.MultipartBodyLengthLimit = config.MaxUploadBytes);
        builder.Logging.ClearProviders().AddSimpleConsole(o => { o.SingleLine = true; o.TimestampFormat = "HH:mm:ss "; });

        builder.Services.AddSingleton(config);
        builder.Services.AddSingleton(NpgsqlDataSource.Create(Npgsql(config.DatabaseUrl)));
        builder.Services.AddSingleton<Db>();
        builder.Services.AddHttpClient();
        builder.Services.AddSingleton<TokenVerifier>();
        builder.Services.AddSingleton<AuthFilter>();
        builder.Services.AddSingleton(gateway ?? (sp => Gateways.Create(config.Messaging, sp.GetRequiredService<IHttpClientFactory>().CreateClient("gateway"))));
        builder.Services.AddSingleton<MessagingService>();
        builder.Services.AddSingleton<FileImporter>();
        builder.Services.AddSingleton<ImportsService>();
        builder.Services.AddHostedService<MessagingWorker>();
        builder.Services.AddHostedService<ImportWorker>();

        var app = builder.Build();
        app.UseExceptionHandler(e => e.Run(WriteError));
        app.UseStatusCodePages(async ctx =>
        {
            // Route inconnue sous /api : même réponse JSON que les autres erreurs.
            var h = ctx.HttpContext;
            if (h.Response.StatusCode == 404 && h.Request.Path.StartsWithSegments("/api"))
            {
                h.Response.ContentType = "application/json; charset=utf-8";
                await h.Response.WriteAsync(JsonSerializer.Serialize(Json.Error(404, $"Cannot {h.Request.Method} {h.Request.Path}"), Json.Options));
            }
        });

        var db = app.Services.GetRequiredService<Db>();
        var tokens = app.Services.GetRequiredService<TokenVerifier>();
        var messaging = app.Services.GetRequiredService<MessagingService>();

        // Santé : publique, vérifie l'accès à la base.
        app.MapGet("/health", async () =>
        {
            try
            {
                await db.Query("SELECT 1");
                return Results.Json(new { status = "ok", database = "ok" }, Json.Options);
            }
            catch
            {
                return Results.Json(new { status = "degraded", database = "unreachable" }, Json.Options, statusCode: 503);
            }
        });

        var api = app.MapGroup("/api/v1");
        api.AddEndpointFilter(app.Services.GetRequiredService<AuthFilter>());

        // Présentation de l'API.
        api.Get("", _ => Task.FromResult<object?>(new Dictionary<string, object>
        {
            ["service"] = "Jatigi API",
            ["description"] = "CRM pour banques et assurances de l’UEMOA — instance de démonstration, données fictives uniquement.",
            ["version"] = Version,
            ["runtime"] = $".NET {Environment.Version}",
            ["health"] = "/health",
            ["routes"] = new Dictionary<string, string>
            {
                ["GET /api/v1/auth/config"] = "Mode de connexion attendu par l’interface",
                ["GET /api/v1/customers?q="] = "Recherche de clients",
                ["GET /api/v1/customers/:id"] = "Fiche client 360° avec comptes",
                ["GET /api/v1/imports"] = "Historique des imports",
                ["GET /api/v1/imports/connectors"] = "Connecteurs SIB disponibles",
                ["POST /api/v1/imports/:connecteur/:jeu"] = "Import d’un arrêté de fin de journée (champ « file »)",
                ["GET /api/v1/imports/:id"] = "Suivi d’un import",
            },
            ["documentation"] = "https://github.com/aboudra015/jatigi#readme",
        })).Public();

        // Lu par l'interface web avant la connexion : aucun secret n'y figure.
        api.Get("/auth/config", async _ =>
        {
            var a = config.Auth;
            if (a.Mode != AuthMode.Keycloak) return (object?)new { mode = "dev", tokenRequired = a.DevToken is not null };
            try { return new { mode = "keycloak", keycloak = new { authority = await tokens.Issuer(), clientId = a.WebClientId } }; }
            catch { throw new Unavailable("Le serveur d’identité ne répond pas encore. Réessayez dans un instant."); }
        }).Public();

        Customers.Map(api, db);
        Kyc.Map(api, db);
        Complaints.Map(api, db);
        Sales.Map(api, db);
        Credit.Map(api, db);
        Collections.Map(api, db);
        Campaigns.Map(api, db, messaging);
        Insurance.Map(api, db);
        Dashboard.Map(api, db);
        MessagingRoutes.Map(api, config, messaging);
        ImportsService.Map(api, app.Services.GetRequiredService<ImportsService>());

        // Tests de contrat uniquement (jamais en production) : un passage de la boucle d'envoi à la demande.
        if (config.TestHooks)
            api.Post("/_test/messaging/tick", async _ => { await messaging.Tick(); return new { ok = true }; }, 200).Public();

        // Interface web : fichiers statiques à la racine, index.html pour les routes du navigateur.
        if (config.WebDir is { } web && Directory.Exists(web))
        {
            var files = new Microsoft.Extensions.FileProviders.PhysicalFileProvider(Path.GetFullPath(web));
            app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = files });
            app.UseStaticFiles(new StaticFileOptions { FileProvider = files });
            app.MapFallback(async h =>
            {
                if (h.Request.Path.StartsWithSegments("/api") || h.Request.Path.StartsWithSegments("/health"))
                {
                    h.Response.StatusCode = 404;
                    return;
                }
                h.Response.ContentType = "text/html; charset=utf-8";
                await h.Response.SendFileAsync(files.GetFileInfo("index.html"));
            });
        }
        return app;
    }

    private static async Task<int> Serve(string[] args)
    {
        var config = AppConfig.Load();
        var app = Build(args, config);
        await app.StartAsync();
        app.Logger.LogInformation("API Jatigi démarrée sur le port {Port} (auth={Auth}, imports={Imports})",
            config.Port, config.Auth.Mode.ToString().ToLowerInvariant(), config.ImportMode.ToString().ToLowerInvariant());
        await app.WaitForShutdownAsync();
        return 0;
    }

    /// Toute erreur devient une réponse JSON { statusCode, message, error } ; une erreur imprévue est journalisée sans détail exposé.
    private static async Task WriteError(HttpContext h)
    {
        var e = h.Features.Get<IExceptionHandlerFeature>()?.Error;
        var (status, body) = e switch
        {
            ApiException api => (api.Status, api.Body ?? Json.Error(api.Status, api.Message)),
            BadHttpRequestException bad => (bad.StatusCode, Json.Error(bad.StatusCode, bad.StatusCode == 413 ? "Fichier trop volumineux." : bad.Message)),
            _ => (500, Json.Error(500, "Internal server error")),
        };
        if (status == 500) h.RequestServices.GetRequiredService<ILogger<WebApplication>>().LogError(e, "Erreur imprévue sur {Path}", h.Request.Path);
        h.Response.StatusCode = status;
        h.Response.ContentType = "application/json; charset=utf-8";
        await h.Response.WriteAsync(JsonSerializer.Serialize(body, Json.Options));
    }
}
