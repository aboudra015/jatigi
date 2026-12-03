using System.Globalization;
using System.Text;
using System.Text.Json.Nodes;
using Npgsql;
using NpgsqlTypes;

namespace Jatigi.Core;

/// Une ligne de résultat, prête à sérialiser : noms de colonnes conservés, types au format de l'API.
public sealed class Row : Dictionary<string, object?>
{
    public string Str(string k) => this[k]?.ToString() ?? throw new InvalidOperationException($"Colonne {k} vide.");
    public string? StrOrNull(string k) => TryGetValue(k, out var v) ? v?.ToString() : null;
    public int Int(string k) => Convert.ToInt32(this[k], CultureInfo.InvariantCulture);
    public bool Bool(string k) => this[k] is true;
    public Row Without(params string[] keys)
    {
        var r = new Row();
        foreach (var (k, v) in this) if (!keys.Contains(k)) r[k] = v;
        return r;
    }
}

/// Accès à PostgreSQL avec le rôle applicatif.
/// Toute donnée client passe par WithInstitution(), qui pose app.institution_id pour la transaction :
/// la RLS de PostgreSQL filtre alors les lignes.
public sealed class Db(NpgsqlDataSource source) : IAsyncDisposable
{
    /// Requête hors périmètre institution (référentiel des institutions, santé).
    public async Task<List<Row>> Query(string sql, params object?[] args)
    {
        await using var conn = await source.OpenConnectionAsync();
        return await Sql.Rows(conn, null, sql, args);
    }

    public async Task<T> WithInstitution<T>(string institutionId, Func<Tx, Task<T>> fn)
    {
        await using var conn = await source.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var t = new Tx(conn, tx);
        // set_config(..., true) : la valeur ne vit que le temps de la transaction.
        await t.Exec("SELECT set_config('app.institution_id', $1, true)", institutionId);
        var result = await fn(t);
        await tx.CommitAsync();
        return result;
    }

    public Task WithInstitution(string institutionId, Func<Tx, Task> fn) =>
        WithInstitution<bool>(institutionId, async t => { await fn(t); return true; });

    public ValueTask DisposeAsync() => source.DisposeAsync();
}

/// Transaction ouverte pour une institution.
public sealed class Tx(NpgsqlConnection conn, NpgsqlTransaction tx)
{
    public Task<List<Row>> Query(string sql, params object?[] args) => Sql.Rows(conn, tx, sql, args);

    public async Task<Row?> One(string sql, params object?[] args) => (await Query(sql, args)).FirstOrDefault();

    /// Exécute et renvoie le nombre de lignes touchées.
    public async Task<int> Exec(string sql, params object?[] args)
    {
        await using var cmd = Sql.Command(conn, tx, sql, args);
        return await cmd.ExecuteNonQueryAsync();
    }
}

/// Paramètres et résultats au même format que la version Node (pg) : les requêtes SQL sont reprises telles quelles.
public static class Sql
{
    public static NpgsqlCommand Command(NpgsqlConnection conn, NpgsqlTransaction? tx, string sql, object?[] args)
    {
        var cmd = new NpgsqlCommand(sql, conn, tx);
        foreach (var a in args)
        {
            // Type « inconnu » : PostgreSQL déduit le type du contexte ($1 comparé à un uuid, une date…).
            cmd.Parameters.Add(new NpgsqlParameter { Value = ToText(a) ?? (object)DBNull.Value, NpgsqlDbType = NpgsqlDbType.Unknown });
        }
        return cmd;
    }

    public static async Task<List<Row>> Rows(NpgsqlConnection conn, NpgsqlTransaction? tx, string sql, object?[] args)
    {
        await using var cmd = Command(conn, tx, sql, args);
        await using var reader = await cmd.ExecuteReaderAsync();
        var rows = new List<Row>();
        do
        {
            while (await reader.ReadAsync())
            {
                var row = new Row();
                for (var i = 0; i < reader.FieldCount; i++) row[reader.GetName(i)] = Read(reader, i);
                rows.Add(row);
            }
        } while (await reader.NextResultAsync());
        return rows;
    }

    /// Valeur de paramètre envoyée en texte, comme le pilote pg de Node.
    public static string? ToText(object? v) => v switch
    {
        null => null,
        string s => s,
        bool b => b ? "true" : "false",
        DateTime d => d.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture),
        DateTimeOffset d => d.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture),
        // Jamais de notation scientifique (1E+15) : PostgreSQL attend 1000000000000000.
        double d when double.IsFinite(d) && Math.Abs(d) < 1e21 && d == Math.Floor(d) => d.ToString("F0", CultureInfo.InvariantCulture),
        double d => d.ToString("0.#################", CultureInfo.InvariantCulture),
        IFormattable f => f.ToString(null, CultureInfo.InvariantCulture),
        System.Collections.IEnumerable e => ArrayLiteral(e),
        _ => v.ToString(),
    };

    /// Tableau PostgreSQL : {"a","b"} avec échappement des guillemets et barres obliques.
    private static string ArrayLiteral(System.Collections.IEnumerable items)
    {
        var sb = new StringBuilder("{");
        var first = true;
        foreach (var item in items)
        {
            if (!first) sb.Append(',');
            first = false;
            var t = ToText(item);
            if (t is null) sb.Append("NULL");
            else sb.Append('"').Append(t.Replace("\\", "\\\\").Replace("\"", "\\\"")).Append('"');
        }
        return sb.Append('}').ToString();
    }

    public static string Iso(DateTime d) =>
        DateTime.SpecifyKind(d, d.Kind == DateTimeKind.Unspecified ? DateTimeKind.Utc : d.Kind)
            .ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);

    private static object? Read(NpgsqlDataReader r, int i)
    {
        if (r.IsDBNull(i)) return null;
        var type = r.GetDataTypeName(i);
        switch (type)
        {
            case "smallint":
            case "integer":
                return r.GetInt32(i);
            case "bigint":
                return r.GetInt64(i).ToString(CultureInfo.InvariantCulture);
            case "numeric":
                return r.GetDecimal(i).ToString(CultureInfo.InvariantCulture);
            case "real":
            case "double precision":
                return r.GetDouble(i);
            case "boolean":
                return r.GetBoolean(i);
            case "json":
            case "jsonb":
                return JsonNode.Parse(r.GetString(i));
            case "timestamp with time zone":
            case "timestamp without time zone":
                return Iso(r.GetDateTime(i));
            case "date":
                // Même rendu que Node : minuit UTC au format ISO.
                return Iso(DateTime.SpecifyKind(r.GetFieldValue<DateOnly>(i).ToDateTime(TimeOnly.MinValue), DateTimeKind.Utc));
            case "uuid":
                return r.GetGuid(i).ToString();
            default:
                if (type.EndsWith("[]", StringComparison.Ordinal))
                {
                    var arr = (Array)r.GetValue(i);
                    return arr.Cast<object?>().Select(x => x is Guid g ? g.ToString() : x).ToArray();
                }
                return r.GetValue(i) is var v && v is string s ? s : Convert.ToString(r.GetValue(i), CultureInfo.InvariantCulture);
        }
    }
}
