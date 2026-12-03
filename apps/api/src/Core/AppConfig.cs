using System.Text.RegularExpressions;

namespace Jatigi.Core;

public enum AuthMode { Keycloak, Dev }
public enum ImportMode { Inline, Queue }
public enum MessagingProvider { Simulation, Twilio, Orange }

public sealed record TwilioConfig(string AccountSid, string AuthToken, string? SmsFrom, string? MessagingServiceSid, string? WhatsappFrom);
public sealed record OrangeConfig(string ClientId, string ClientSecret, string SenderNumber, string? SenderName);

public sealed record AuthConfig(
    AuthMode Mode,
    string? Issuer,
    /// Adresse interne du realm : l'émetteur public est lu dans la découverte OpenID, les clés sur le réseau interne.
    string? DiscoveryUrl,
    string? Audience,
    string? JwksUrl,
    string InstitutionClaim,
    /// Mode dev : secret attendu dans l'en-tête x-dev-token.
    string? DevToken,
    string WebClientId);

public sealed record MessagingConfig(
    MessagingProvider Provider,
    string? PublicUrl,
    string? WebhookToken,
    double RatePerSecond,
    (int Start, int End)? QuietHours,
    string TimeZone,
    bool Worker,
    TwilioConfig? Twilio,
    OrangeConfig? Orange);

/// Configuration lue une seule fois depuis l'environnement (mêmes variables que la version précédente).
public sealed record AppConfig(
    string Environment,
    int Port,
    string DatabaseUrl,
    string? DatabaseAdminUrl,
    string AppDbRole,
    ImportMode ImportMode,
    string ImportDir,
    long MaxUploadBytes,
    string? WebDir,
    string MigrationsDir,
    bool SeedDemo,
    bool TestHooks,
    AuthConfig Auth,
    MessagingConfig Messaging)
{
    public static AppConfig Load(IDictionary<string, string?>? source = null)
    {
        source ??= System.Environment.GetEnvironmentVariables().Cast<System.Collections.DictionaryEntry>()
            .ToDictionary(e => (string)e.Key, e => (string?)e.Value);
        string? Env(string k) => source.TryGetValue(k, out var v) && !string.IsNullOrEmpty(v) ? v : null;

        var env = Env("NODE_ENV") ?? Env("ASPNETCORE_ENVIRONMENT")?.ToLowerInvariant() ?? "development";
        var modeText = Env("AUTH_MODE") ?? "keycloak";
        var mode = modeText switch
        {
            "keycloak" => AuthMode.Keycloak,
            "dev" => AuthMode.Dev,
            _ => throw new ConfigException($"AUTH_MODE inconnu : {modeText}"),
        };
        if (mode == AuthMode.Dev && env == "production") throw new ConfigException("AUTH_MODE=dev est interdit en production.");
        var devToken = Env("DEV_AUTH_TOKEN");
        if (mode == AuthMode.Dev && devToken is not null && devToken.Length < 32)
            throw new ConfigException("DEV_AUTH_TOKEN doit faire au moins 32 caractères.");
        var databaseUrl = Env("DATABASE_URL") ?? throw new ConfigException("DATABASE_URL est obligatoire.");

        // La file d'imports passe désormais par PostgreSQL : plus de Redis.
        var importMode = (Env("IMPORT_MODE") ?? "inline") switch
        {
            "inline" => ImportMode.Inline,
            "queue" => ImportMode.Queue,
            var other => throw new ConfigException($"IMPORT_MODE inconnu : {other}"),
        };

        var issuer = Env("KEYCLOAK_ISSUER");
        var discoveryUrl = Env("KEYCLOAK_DISCOVERY_URL")?.TrimEnd('/');
        if (mode == AuthMode.Keycloak && issuer is null && discoveryUrl is null)
            throw new ConfigException("KEYCLOAK_ISSUER (ou KEYCLOAK_DISCOVERY_URL) est obligatoire en mode keycloak.");
        var keysBase = discoveryUrl ?? issuer;

        return new AppConfig(
            Environment: env,
            Port: int.Parse(Env("PORT") ?? "3000"),
            DatabaseUrl: databaseUrl,
            DatabaseAdminUrl: Env("DATABASE_ADMIN_URL"),
            AppDbRole: Env("APP_DB_ROLE") ?? "jatigi_app",
            ImportMode: importMode,
            ImportDir: Env("IMPORT_DIR") ?? "/tmp/jatigi-imports",
            MaxUploadBytes: long.Parse(Env("MAX_UPLOAD_MB") ?? "50") * 1024 * 1024,
            WebDir: Env("WEB_DIR"),
            MigrationsDir: Env("MIGRATIONS_DIR") ?? Path.Combine(AppContext.BaseDirectory, "migrations"),
            SeedDemo: Env("SEED_DEMO") == "true",
            TestHooks: Env("ENABLE_TEST_HOOKS") == "true" && env != "production",
            Auth: new AuthConfig(
                mode, issuer, discoveryUrl, Env("KEYCLOAK_AUDIENCE"),
                Env("KEYCLOAK_JWKS_URL") ?? (keysBase is null ? null : $"{keysBase}/protocol/openid-connect/certs"),
                Env("KEYCLOAK_INSTITUTION_CLAIM") ?? "institution",
                devToken,
                Env("KEYCLOAK_WEB_CLIENT_ID") ?? "jatigi-web"),
            Messaging: LoadMessaging(Env, source));
    }

    /// « 21-8 » → (21, 8) ; « off » → null ; absent → 21 h – 8 h.
    public static (int, int)? ParseQuietHours(string? v)
    {
        if (v is null) return (21, 8);
        if (v.Length == 0 || v == "off") return null;
        var m = Regex.Match(v.Trim(), @"^(\d{1,2})-(\d{1,2})$");
        if (!m.Success) throw new ConfigException("MESSAGING_QUIET_HOURS doit ressembler à « 21-8 » ou valoir « off ».");
        int a = int.Parse(m.Groups[1].Value), b = int.Parse(m.Groups[2].Value);
        if (a > 23 || b > 23 || a == b) throw new ConfigException("MESSAGING_QUIET_HOURS doit ressembler à « 21-8 » ou valoir « off ».");
        return (a, b);
    }

    /// auto (défaut) : la passerelle dont les identifiants sont présents — Twilio en test, Orange en production —, sinon la simulation.
    public static MessagingProvider ChooseProvider(Func<string, string?> env)
    {
        var asked = env("MESSAGING_PROVIDER") ?? "auto";
        if (asked != "auto")
        {
            return asked switch
            {
                "simulation" => MessagingProvider.Simulation,
                "twilio" => MessagingProvider.Twilio,
                "orange" => MessagingProvider.Orange,
                _ => throw new ConfigException("MESSAGING_PROVIDER doit valoir auto, simulation, twilio ou orange."),
            };
        }
        var twilio = env("TWILIO_ACCOUNT_SID") is not null;
        var orange = env("ORANGE_CLIENT_ID") is not null;
        if (twilio && orange) throw new ConfigException("Identifiants Twilio et Orange présents : précisez MESSAGING_PROVIDER.");
        return twilio ? MessagingProvider.Twilio : orange ? MessagingProvider.Orange : MessagingProvider.Simulation;
    }

    private static MessagingConfig LoadMessaging(Func<string, string?> env, IDictionary<string, string?> raw)
    {
        var provider = ChooseProvider(env);
        var rate = double.Parse(env("MESSAGING_RATE_PER_SECOND") ?? "5", System.Globalization.CultureInfo.InvariantCulture);
        if (!(rate > 0 && rate <= 100)) throw new ConfigException("MESSAGING_RATE_PER_SECOND doit être compris entre 1 et 100.");
        var token = env("MESSAGING_WEBHOOK_TOKEN");
        if (token is not null && token.Length < 24) throw new ConfigException("MESSAGING_WEBHOOK_TOKEN doit faire au moins 24 caractères.");
        // Une variable présente mais vide désactive la plage horaire, comme « off ».
        raw.TryGetValue("MESSAGING_QUIET_HOURS", out var quietRaw);
        TwilioConfig? twilio = null;
        OrangeConfig? orange = null;
        if (provider == MessagingProvider.Twilio)
        {
            var sid = env("TWILIO_ACCOUNT_SID");
            var auth = env("TWILIO_AUTH_TOKEN");
            if (sid is null || auth is null) throw new ConfigException("TWILIO_ACCOUNT_SID et TWILIO_AUTH_TOKEN sont obligatoires avec Twilio.");
            if (env("TWILIO_SMS_FROM") is null && env("TWILIO_MESSAGING_SERVICE_SID") is null && env("TWILIO_WHATSAPP_FROM") is null)
                throw new ConfigException("Twilio : indiquez TWILIO_SMS_FROM, TWILIO_MESSAGING_SERVICE_SID ou TWILIO_WHATSAPP_FROM.");
            twilio = new TwilioConfig(sid, auth, env("TWILIO_SMS_FROM"), env("TWILIO_MESSAGING_SERVICE_SID"), env("TWILIO_WHATSAPP_FROM"));
        }
        if (provider == MessagingProvider.Orange)
        {
            var id = env("ORANGE_CLIENT_ID");
            var secret = env("ORANGE_CLIENT_SECRET");
            var sender = env("ORANGE_SENDER_NUMBER");
            if (id is null || secret is null || sender is null)
                throw new ConfigException("ORANGE_CLIENT_ID, ORANGE_CLIENT_SECRET et ORANGE_SENDER_NUMBER sont obligatoires avec Orange.");
            orange = new OrangeConfig(id, secret, Regex.Replace(sender, @"^\+|^00", ""), env("ORANGE_SENDER_NAME"));
        }
        return new MessagingConfig(
            provider,
            (env("MESSAGING_PUBLIC_URL") ?? env("RENDER_EXTERNAL_URL"))?.TrimEnd('/'),
            token,
            rate,
            ParseQuietHours(quietRaw),
            env("MESSAGING_TIMEZONE") ?? "Africa/Bamako",
            env("MESSAGING_WORKER") != "off",
            twilio,
            orange);
    }
}

public sealed class ConfigException(string message) : Exception(message);
