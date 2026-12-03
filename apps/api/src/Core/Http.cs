using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace Jatigi.Core;

/// Erreur métier renvoyée telle quelle au client : { statusCode, message, error }.
public class ApiException(int status, string message, object? body = null) : Exception(message)
{
    public int Status { get; } = status;
    /// Corps de réponse imposé (santé dégradée), à la place du format standard.
    public object? Body { get; } = body;
}

public sealed class BadRequest(string m) : ApiException(400, m);
public sealed class Unauthorized(string m) : ApiException(401, m);
public sealed class Forbidden(string m) : ApiException(403, m);
public sealed class NotFound(string m) : ApiException(404, m);
public sealed class Conflict(string m) : ApiException(409, m);
public sealed class Unavailable(string m, object? body = null) : ApiException(503, m, body);

public static class Json
{
    /// Noms de propriétés repris tels quels (snake_case des colonnes, camelCase des objets composés).
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = null,
        DictionaryKeyPolicy = null,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    public static string ErrorName(int status) => status switch
    {
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        413 => "Payload Too Large",
        503 => "Service Unavailable",
        _ => "Internal Server Error",
    };

    public static object Error(int status, string message) => new Dictionary<string, object>
    {
        ["message"] = message,
        ["error"] = ErrorName(status),
        ["statusCode"] = status,
    };
}

/// Lecture stricte du corps des requêtes : un champ invalide renvoie un 400 qui le nomme.
public sealed class Body
{
    private readonly JsonObject raw;

    public Body(JsonNode? node)
    {
        raw = node as JsonObject ?? throw new BadRequest("Corps JSON attendu.");
    }

    public JsonNode? Get(string name) => raw[name];

    private static bool IsNullOrBlank(JsonNode? v) =>
        v is null || (v is JsonValue jv && jv.TryGetValue<string>(out var s) && s.Trim().Length == 0);

    public string String(string name, int max = 2000)
    {
        var v = Get(name);
        if (v is not JsonValue jv || !jv.TryGetValue<string>(out var s) || s.Trim().Length == 0)
            throw new BadRequest($"« {name} » est obligatoire.");
        if (s.Length > max) throw new BadRequest($"« {name} » dépasse {max} caractères.");
        return s.Trim();
    }

    public string? OptionalString(string name, int max = 2000) => IsNullOrBlank(Get(name)) ? null : String(name, max);

    public string Enum(string name, IReadOnlyCollection<string> values)
    {
        var v = Get(name);
        if (v is not JsonValue jv || !jv.TryGetValue<string>(out var s) || !values.Contains(s))
            throw new BadRequest($"« {name} » doit valoir : {string.Join(", ", values)}.");
        return s;
    }

    public string? OptionalEnum(string name, IReadOnlyCollection<string> values)
    {
        var v = Get(name);
        if (v is null || (v is JsonValue jv && jv.TryGetValue<string>(out var s) && s.Length == 0)) return null;
        return Enum(name, values);
    }

    public bool Boolean(string name)
    {
        if (Get(name) is JsonValue jv && jv.TryGetValue<bool>(out var b)) return b;
        throw new BadRequest($"« {name} » doit être vrai ou faux.");
    }

    public double? OptionalNumber(string name, double min, double max)
    {
        var v = Get(name);
        if (v is null) return null;
        double n;
        if (v is JsonValue jv && jv.TryGetValue<double>(out var d)) n = d;
        else if (v is JsonValue js && js.TryGetValue<string>(out var s))
        {
            if (s.Length == 0) return null;
            n = JsNumber(s);
        }
        else n = double.NaN;
        if (!double.IsFinite(n) || n < min || n > max) throw new BadRequest($"« {name} » doit être un nombre entre {Num(min)} et {Num(max)}.");
        return n;
    }

    public string? OptionalDate(string name)
    {
        var v = Get(name);
        if (v is null) return null;
        if (v is JsonValue jv && jv.TryGetValue<string>(out var s))
        {
            if (s.Length == 0) return null;
            if (Regex.IsMatch(s, @"^\d{4}-\d{2}-\d{2}$") && DateOnly.TryParseExact(s, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _))
                return s;
        }
        throw new BadRequest($"« {name} » doit être une date AAAA-MM-JJ.");
    }

    public string[]? OptionalStringArray(string name)
    {
        var v = Get(name);
        if (v is null) return null;
        if (v is not JsonArray a) return null;
        return a.Select(x => x is JsonValue jv && jv.TryGetValue<string>(out var s) ? s : null).Where(s => s is not null).Cast<string>().ToArray();
    }

    /// Conversion d'un texte en nombre à la manière de Number() en JavaScript (texte vide exclu en amont).
    private static double JsNumber(string s) =>
        double.TryParse(s.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var d) ? d : double.NaN;

    /// Nombre affiché comme en JavaScript (1e13 → 10000000000000).
    public static string Num(double d) => d.ToString("0.############", CultureInfo.InvariantCulture);
}

public static class Ids
{
    public static readonly Regex Uuid = new("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", RegexOptions.IgnoreCase);
    public static bool IsUuid(string? s) => s is not null && Uuid.IsMatch(s);
}
