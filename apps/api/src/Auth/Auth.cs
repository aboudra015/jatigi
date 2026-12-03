using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Jatigi.Core;

namespace Jatigi.Auth;

/// Rôles Jatigi, définis comme rôles de realm dans Keycloak.
public static class Role
{
    public const string Admin = "jatigi-admin";
    public const string Agent = "charge-clientele";
    public const string Compliance = "conformite";
    public const string Credit = "analyste-credit";
    public const string Claims = "gestionnaire-sinistres";
}

public sealed record Principal(string UserId, string Username, string InstitutionId, string InstitutionCode, string[] Roles);

public sealed record VerifiedIdentity(string UserId, string Username, string InstitutionCode, string[] Roles);

/// Marqueurs posés sur les routes : publique, ou rôles requis (au moins un).
public sealed class PublicRoute;
public sealed record RequiredRoles(string[] Roles);

public sealed class InvalidTokenException(string message) : Exception(message);

/// Vérifie un jeton d'accès Keycloak (RS256) : signature, émetteur, audience, dates, claim institution.
public sealed class TokenVerifier(AppConfig config, IHttpClientFactory http)
{
    private Task<string>? issuerTask;
    private readonly object gate = new();
    private readonly ConcurrentDictionary<string, RSA> keys = new();
    private DateTime keysFetchedAt = DateTime.MinValue;
    private readonly SemaphoreSlim keysLock = new(1, 1);

    /// Émetteur attendu : configuré, sinon lu une fois dans la découverte OpenID (nouvel essai après un échec).
    public Task<string> Issuer()
    {
        if (config.Auth.Issuer is { } iss) return Task.FromResult(iss);
        lock (gate)
        {
            issuerTask ??= Discover();
            return issuerTask;
        }
    }

    private async Task<string> Discover()
    {
        try
        {
            using var client = http.CreateClient();
            client.Timeout = TimeSpan.FromSeconds(5);
            var res = await client.GetAsync($"{config.Auth.DiscoveryUrl}/.well-known/openid-configuration");
            if (!res.IsSuccessStatusCode) throw new InvalidOperationException($"découverte OpenID : HTTP {(int)res.StatusCode}");
            var iss = JsonNode.Parse(await res.Content.ReadAsStringAsync())?["issuer"]?.GetValue<string>();
            if (string.IsNullOrEmpty(iss)) throw new InvalidOperationException("découverte OpenID sans émetteur");
            return iss;
        }
        catch
        {
            lock (gate) issuerTask = null;
            throw;
        }
    }

    public async Task<VerifiedIdentity> Verify(string token)
    {
        string issuer;
        try { issuer = await Issuer(); }
        catch (Exception e) { throw new InvalidTokenException($"Serveur d’identité injoignable : {e.Message}"); }

        JsonObject payload;
        try { payload = await CheckSignature(token); }
        catch (InvalidTokenException e) { throw new InvalidTokenException($"Jeton refusé : {e.Message}"); }
        catch (Exception e) { throw new InvalidTokenException($"Jeton refusé : {e.Message}"); }

        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        if (payload["exp"] is JsonValue exp && exp.GetValue<double>() <= now) throw new InvalidTokenException("Jeton refusé : \"exp\" claim timestamp check failed");
        if (payload["nbf"] is JsonValue nbf && nbf.GetValue<double>() > now) throw new InvalidTokenException("Jeton refusé : \"nbf\" claim timestamp check failed");
        if (payload["iss"]?.GetValue<string>() != issuer) throw new InvalidTokenException("Jeton refusé : unexpected \"iss\" claim value");
        if (config.Auth.Audience is { } aud)
        {
            var ok = payload["aud"] switch
            {
                JsonValue v => v.GetValue<string>() == aud,
                JsonArray a => a.Any(x => x?.GetValue<string>() == aud),
                _ => false,
            };
            if (!ok) throw new InvalidTokenException("Jeton refusé : unexpected \"aud\" claim value");
        }

        var claim = config.Auth.InstitutionClaim;
        if (payload[claim] is not JsonValue inst || !inst.TryGetValue<string>(out var institution) || institution.Length == 0)
            throw new InvalidTokenException($"Le jeton ne porte pas la claim « {claim} ».");
        var roles = payload["realm_access"]?["roles"] is JsonArray ra
            ? ra.Select(r => r is JsonValue jv && jv.TryGetValue<string>(out var s) ? s : null).Where(s => s is not null).Cast<string>().ToArray()
            : [];
        var sub = payload["sub"]?.ToString() ?? "";
        return new VerifiedIdentity(sub, payload["preferred_username"]?.ToString() ?? sub, institution, roles);
    }

    private async Task<JsonObject> CheckSignature(string token)
    {
        var parts = token.Split('.');
        if (parts.Length != 3) throw new InvalidTokenException("Invalid Compact JWS");
        var header = JsonNode.Parse(B64(parts[0])) as JsonObject ?? throw new InvalidTokenException("Invalid Compact JWS");
        if (header["alg"]?.GetValue<string>() != "RS256") throw new InvalidTokenException("unsupported \"alg\" (Algorithm) Header Parameter value");
        var kid = header["kid"]?.GetValue<string>() ?? "";
        var rsa = await Key(kid) ?? throw new InvalidTokenException("no applicable key found in the JSON Web Key Set");
        var data = Encoding.ASCII.GetBytes($"{parts[0]}.{parts[1]}");
        if (!rsa.VerifyData(data, B64(parts[2]), HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1))
            throw new InvalidTokenException("signature verification failed");
        return JsonNode.Parse(B64(parts[1])) as JsonObject ?? throw new InvalidTokenException("JWT Claims Set must be a top-level JSON object");
    }

    /// Clé publique du serveur d'identité ; le jeu de clés est relu si la clé est inconnue (rotation), au plus toutes les 30 s.
    private async Task<RSA?> Key(string kid)
    {
        if (keys.TryGetValue(kid, out var k)) return k;
        await keysLock.WaitAsync();
        try
        {
            if (keys.TryGetValue(kid, out k)) return k;
            if (DateTime.UtcNow - keysFetchedAt < TimeSpan.FromSeconds(30) && !keys.IsEmpty) return null;
            using var client = http.CreateClient();
            client.Timeout = TimeSpan.FromSeconds(5);
            var jwks = JsonNode.Parse(await client.GetStringAsync(config.Auth.JwksUrl))?["keys"] as JsonArray ?? [];
            keysFetchedAt = DateTime.UtcNow;
            foreach (var j in jwks.OfType<JsonObject>())
            {
                if (j["kty"]?.GetValue<string>() != "RSA" || j["n"] is null || j["e"] is null) continue;
                var rsa = RSA.Create();
                rsa.ImportParameters(new RSAParameters { Modulus = B64(j["n"]!.GetValue<string>()), Exponent = B64(j["e"]!.GetValue<string>()) });
                keys[j["kid"]?.GetValue<string>() ?? ""] = rsa;
            }
            return keys.TryGetValue(kid, out k) ? k : (kid == "" && keys.Count == 1 ? keys.Values.First() : null);
        }
        finally { keysLock.Release(); }
    }

    private static byte[] B64(string s)
    {
        s = s.Replace('-', '+').Replace('_', '/');
        return Convert.FromBase64String(s.PadRight(s.Length + (4 - s.Length % 4) % 4, '='));
    }
}

/// Filtre global : chaque requête doit porter une identité valide rattachée à une institution connue.
/// Mode keycloak : Authorization: Bearer. Mode dev (interdit en production) : en-têtes x-dev-*.
public sealed class AuthFilter(AppConfig config, TokenVerifier verifier, Db db) : IEndpointFilter
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext ctx, EndpointFilterDelegate next)
    {
        var http = ctx.HttpContext;
        var meta = http.GetEndpoint()?.Metadata;
        if (meta?.GetMetadata<PublicRoute>() is not null) return await next(ctx);

        var identity = await Identify(http.Request);
        var inst = (await db.Query("SELECT id, code FROM institutions WHERE code = $1", identity.InstitutionCode)).FirstOrDefault()
            ?? throw new Forbidden($"Institution inconnue : {identity.InstitutionCode}");
        http.Items[nameof(Principal)] = new Principal(identity.UserId, identity.Username, inst.Str("id"), identity.InstitutionCode, identity.Roles);

        var required = meta?.GetMetadata<RequiredRoles>()?.Roles;
        if (required is { Length: > 0 } && !required.Any(identity.Roles.Contains))
            throw new Forbidden($"Rôle requis : {string.Join(" ou ", required)}");
        return await next(ctx);
    }

    private async Task<VerifiedIdentity> Identify(HttpRequest req)
    {
        if (config.Auth.Mode == AuthMode.Dev)
        {
            if (config.Auth.DevToken is { } expected && !SafeEqual(req.Headers["x-dev-token"].ToString(), expected))
                throw new Unauthorized("En-tête x-dev-token absent ou invalide.");
            var user = req.Headers["x-dev-user"].ToString();
            var inst = req.Headers["x-dev-institution"].ToString();
            if (user.Length == 0 || inst.Length == 0) throw new Unauthorized("En-têtes x-dev-user et x-dev-institution requis.");
            var roles = req.Headers["x-dev-roles"].ToString().Split(',').Select(r => r.Trim()).Where(r => r.Length > 0).ToArray();
            return new VerifiedIdentity(user, user, inst, roles);
        }
        var header = req.Headers.Authorization.ToString();
        var parts = header.Split(' ');
        if (parts.Length < 2 || !parts[0].Equals("bearer", StringComparison.OrdinalIgnoreCase) || parts[1].Length == 0)
            throw new Unauthorized("Jeton Bearer manquant.");
        try { return await verifier.Verify(parts[1]); }
        catch (InvalidTokenException e) { throw new Unauthorized(e.Message); }
    }

    /// Comparaison en temps constant, pour ne rien révéler du secret attendu.
    public static bool SafeEqual(string given, string expected) =>
        CryptographicOperations.FixedTimeEquals(SHA256.HashData(Encoding.UTF8.GetBytes(given)), SHA256.HashData(Encoding.UTF8.GetBytes(expected)));
}

public static class PrincipalExtensions
{
    public static Principal Principal(this HttpContext h) =>
        h.Items[nameof(Auth.Principal)] as Principal ?? throw new InvalidOperationException("Aucune identité sur la requête.");
}

/// Écrit dans le journal d'audit, dans la transaction de l'opération auditée.
public static class Audit
{
    public static Task Record(Tx t, string institutionId, string actor, string action, string entity, string? entityId = null, object? details = null) =>
        t.Exec(
            "INSERT INTO audit_log (institution_id, actor, action, entity, entity_id, details) VALUES ($1, $2, $3, $4, $5, $6)",
            institutionId, actor, action, entity, entityId, JsonSerializer.Serialize(details ?? new { }, Json.Options));
}
