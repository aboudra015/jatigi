using System.Text.Json;
using System.Text.Json.Nodes;
using Jatigi.Auth;

namespace Jatigi.Core;

/// Contexte d'une requête : identité, paramètres, corps JSON déjà lu.
public sealed class Req(HttpContext http, JsonNode? body)
{
    public HttpContext Http { get; } = http;
    public Principal P => Http.Principal();
    public string Route(string name) => Http.Request.RouteValues[name]?.ToString() ?? "";
    public string? Query(string name) => Http.Request.Query.TryGetValue(name, out var v) && v.Count > 0 ? v[0] : null;
    /// Corps JSON ; une requête sans corps vaut {} (comme Express).
    public Body Body => new(body ?? new JsonObject());
    public JsonNode? RawBody => body;
}

/// Résultat non JSON (fichier CSV, réponse texte d'une passerelle).
public sealed record RawResult(string ContentType, string Content, int Status = 200, string? FileName = null, IReadOnlyDictionary<string, string>? Headers = null);

public static class RouteExtensions
{
    public static RouteHandlerBuilder Get(this RouteGroupBuilder g, string pattern, Func<Req, Task<object?>> fn, int status = 200) =>
        g.MapGet(pattern, (Func<HttpContext, Task<IResult>>)(h => Run(h, fn, status, readBody: false)));

    /// POST : 201 par défaut, comme la version précédente de l'API.
    public static RouteHandlerBuilder Post(this RouteGroupBuilder g, string pattern, Func<Req, Task<object?>> fn, int status = 201) =>
        g.MapPost(pattern, (Func<HttpContext, Task<IResult>>)(h => Run(h, fn, status, readBody: true)));

    public static RouteHandlerBuilder Put(this RouteGroupBuilder g, string pattern, Func<Req, Task<object?>> fn) =>
        g.MapPut(pattern, (Func<HttpContext, Task<IResult>>)(h => Run(h, fn, 200, readBody: true)));

    public static RouteHandlerBuilder Patch(this RouteGroupBuilder g, string pattern, Func<Req, Task<object?>> fn) =>
        g.MapPatch(pattern, (Func<HttpContext, Task<IResult>>)(h => Run(h, fn, 200, readBody: true)));

    public static RouteHandlerBuilder Roles(this RouteHandlerBuilder b, params string[] roles) => b.WithMetadata(new RequiredRoles(roles));
    public static RouteHandlerBuilder Public(this RouteHandlerBuilder b) => b.WithMetadata(new PublicRoute());

    private static async Task<IResult> Run(HttpContext h, Func<Req, Task<object?>> fn, int status, bool readBody)
    {
        JsonNode? body = null;
        if (readBody && h.Request.HasJsonContentType())
        {
            using var sr = new StreamReader(h.Request.Body);
            var text = await sr.ReadToEndAsync();
            if (text.Trim().Length > 0)
            {
                try { body = JsonNode.Parse(text); }
                catch (JsonException) { throw new BadRequest("Corps JSON invalide."); }
            }
        }
        var result = await fn(new Req(h, body));
        return result switch
        {
            RawResult raw => new Raw(raw),
            IResult ir => ir,
            _ => Results.Json(result, Json.Options, statusCode: status),
        };
    }

    /// Réponse texte avec ses en-têtes (téléchargement, compteurs).
    private sealed class Raw(RawResult raw) : IResult
    {
        public async Task ExecuteAsync(HttpContext h)
        {
            h.Response.StatusCode = raw.Status;
            h.Response.ContentType = raw.ContentType;
            if (raw.FileName is not null) h.Response.Headers.ContentDisposition = $"attachment; filename=\"{raw.FileName}\"";
            foreach (var (k, v) in raw.Headers ?? new Dictionary<string, string>()) h.Response.Headers[k] = v;
            await h.Response.WriteAsync(raw.Content);
        }
    }
}
