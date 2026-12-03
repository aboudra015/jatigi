using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Jatigi.Imports;

/// Règle d'un champ : colonne source, transformations, table de codes SIB → Jatigi, valeur par défaut.
public sealed record FieldRule(string Column, bool Required = false, string[]? Transforms = null, Dictionary<string, string>? Values = null, string? Default = null);

/// Correspondance déclarative d'un jeu de données : brancher un nouveau SIB revient à écrire un DatasetMapping, pas du code.
public sealed record DatasetMapping(char Delimiter, Encoding Encoding, Dictionary<string, FieldRule> Fields, string? DefaultDialCode = null);

public sealed record ConnectorDefinition(string Id, string Label, Dictionary<string, DatasetMapping> Datasets);

public sealed record ParsedRow(int Line, Dictionary<string, string?> Value);
public sealed record RowError(int Line, string Message);
public sealed record ParsedFile(List<ParsedRow> Rows, List<RowError> Errors, int Total);

public sealed class FileFormatException(string message) : Exception(message);
public sealed class TransformException(string message) : Exception(message);

public static class Mapping
{
    public static readonly string[] Datasets = ["customers", "accounts", "arrears"];

    private static bool IsRealDate(int y, int m, int d) => m is >= 1 and <= 12 && d >= 1 && y >= 1 && d <= DateTime.DaysInMonth(y, m);

    public static string ApplyTransform(string value, string t, string? dialCode)
    {
        switch (t)
        {
            case "trim": return value.Trim();
            case "upper": return value.ToUpperInvariant();
            case "lower": return value.ToLowerInvariant();
            case "date_dmy":
            {
                var m = Regex.Match(value, @"^(\d{2})/(\d{2})/(\d{4})$");
                if (!m.Success || !IsRealDate(int.Parse(m.Groups[3].Value), int.Parse(m.Groups[2].Value), int.Parse(m.Groups[1].Value)))
                    throw new TransformException($"date invalide « {value} » (attendu JJ/MM/AAAA)");
                return $"{m.Groups[3].Value}-{m.Groups[2].Value}-{m.Groups[1].Value}";
            }
            case "date_iso":
            {
                var m = Regex.Match(value, @"^(\d{4})-(\d{2})-(\d{2})$");
                if (!m.Success || !IsRealDate(int.Parse(m.Groups[1].Value), int.Parse(m.Groups[2].Value), int.Parse(m.Groups[3].Value)))
                    throw new TransformException($"date invalide « {value} » (attendu AAAA-MM-JJ)");
                return value;
            }
            case "decimal_fr":
            {
                // Espaces, insécables compris, retirés ; première virgule décimale remplacée par un point.
                var v = Regex.Replace(value, @"[\s  ]", "");
                var comma = v.IndexOf(',');
                if (comma >= 0) v = v[..comma] + "." + v[(comma + 1)..];
                if (!Regex.IsMatch(v, @"^-?\d+(\.\d+)?$")) throw new TransformException($"montant invalide « {value} »");
                return v;
            }
            case "integer":
                if (!Regex.IsMatch(value, @"^\d+$")) throw new TransformException($"nombre entier invalide « {value} »");
                return value;
            case "decimal":
                if (!Regex.IsMatch(value, @"^-?\d+(\.\d+)?$")) throw new TransformException($"montant invalide « {value} »");
                return value;
            case "phone":
            {
                var digits = Regex.Replace(value, @"[\s.\-()]", "");
                if (digits.StartsWith("00", StringComparison.Ordinal)) digits = "+" + digits[2..];
                if (digits.StartsWith('+'))
                {
                    if (!Regex.IsMatch(digits, @"^\+\d{8,15}$")) throw new TransformException($"téléphone invalide « {value} »");
                    return digits;
                }
                if (dialCode is not null && digits.StartsWith(dialCode, StringComparison.Ordinal) && digits.Length == dialCode.Length + 8) return "+" + digits;
                if (dialCode is not null && Regex.IsMatch(digits, @"^\d{8}$")) return $"+{dialCode}{digits}";
                throw new TransformException($"téléphone invalide « {value} »");
            }
            case "email":
                if (!Regex.IsMatch(value, @"^[^\s@]+@[^\s@]+\.[^\s@]+$")) throw new TransformException($"e-mail invalide « {value} »");
                return value.ToLowerInvariant();
            default:
                throw new TransformException($"transformation inconnue « {t} »");
        }
    }

    /// Applique les règles à une ligne brute : la valeur, ou la liste des erreurs.
    public static (Dictionary<string, string?>? Value, List<string> Errors) MapRecord(IReadOnlyDictionary<string, string> raw, DatasetMapping mapping)
    {
        var value = new Dictionary<string, string?>();
        var errors = new List<string>();
        foreach (var (field, rule) in mapping.Fields)
        {
            string? v = (raw.TryGetValue(rule.Column, out var cell) ? cell : "").Trim();
            if (v.Length == 0) v = rule.Default;
            if (v is null)
            {
                if (rule.Required) errors.Add($"{rule.Column} : valeur obligatoire manquante");
                value[field] = null;
                continue;
            }
            try
            {
                foreach (var t in rule.Transforms ?? []) v = ApplyTransform(v, t, mapping.DefaultDialCode);
                if (rule.Values is not null)
                {
                    if (!rule.Values.TryGetValue(v, out var mapped))
                        throw new TransformException($"code inconnu « {v} » (attendu : {string.Join(", ", rule.Values.Keys)})");
                    v = mapped;
                }
                value[field] = v;
            }
            catch (TransformException e)
            {
                errors.Add($"{rule.Column} : {e.Message}");
            }
        }
        return errors.Count > 0 ? (null, errors) : (value, errors);
    }

    /// Lit un fichier délimité complet. Une colonne attendue absente bloque tout le fichier.
    public static ParsedFile ParseFile(byte[] content, DatasetMapping mapping)
    {
        var text = mapping.Encoding.GetString(content);
        if (text.StartsWith('﻿')) text = text[1..];
        List<List<string>> records;
        try { records = DelimitedReader.Read(text, mapping.Delimiter); }
        catch (FormatException e) { throw new FileFormatException($"Fichier illisible : {e.Message}"); }
        if (records.Count == 0) throw new FileFormatException("Fichier illisible : fichier vide");
        var header = records[0].Select(h => h.Trim()).ToList();
        var missing = mapping.Fields.Values.Select(r => r.Column).Where(c => !header.Contains(c)).ToList();
        if (missing.Count > 0) throw new FileFormatException($"Colonnes absentes du fichier : {string.Join(", ", missing)}");

        var result = new ParsedFile([], [], records.Count - 1);
        for (var i = 1; i < records.Count; i++)
        {
            var line = i + 1; // ligne 1 = en-tête
            var rec = records[i];
            if (rec.Count != header.Count)
            {
                result.Errors.Add(new RowError(line, $"{rec.Count} colonnes au lieu de {header.Count}"));
                continue;
            }
            var raw = new Dictionary<string, string>();
            for (var c = 0; c < header.Count; c++) raw[header[c]] = rec[c];
            var (value, errors) = MapRecord(raw, mapping);
            if (value is not null) result.Rows.Add(new ParsedRow(line, value));
            else result.Errors.Add(new RowError(line, string.Join(" ; ", errors)));
        }
        return result;
    }
}

/// Lecteur de fichier délimité (RFC 4180 tolérant) : guillemets doublés, séparateurs et sauts de ligne entre guillemets,
/// guillemet isolé au milieu d'un champ gardé tel quel. Les lignes vides sont ignorées.
public static class DelimitedReader
{
    public static List<List<string>> Read(string text, char delimiter)
    {
        var rows = new List<List<string>>();
        var row = new List<string>();
        var field = new StringBuilder();
        var inQuotes = false;
        var fieldStart = true;
        for (var i = 0; i < text.Length; i++)
        {
            var ch = text[i];
            if (inQuotes)
            {
                if (ch == '"')
                {
                    if (i + 1 < text.Length && text[i + 1] == '"') { field.Append('"'); i++; }
                    else inQuotes = false;
                }
                else field.Append(ch);
                continue;
            }
            if (ch == '"' && fieldStart) { inQuotes = true; fieldStart = false; continue; }
            if (ch == delimiter) { row.Add(field.ToString()); field.Clear(); fieldStart = true; continue; }
            if (ch is '\r' or '\n')
            {
                if (ch == '\r' && i + 1 < text.Length && text[i + 1] == '\n') i++;
                row.Add(field.ToString());
                field.Clear();
                if (row.Count > 1 || row[0].Length > 0) rows.Add(row);
                row = [];
                fieldStart = true;
                continue;
            }
            field.Append(ch);
            fieldStart = false;
        }
        if (inQuotes) throw new FormatException("guillemet non fermé");
        if (field.Length > 0 || row.Count > 0)
        {
            row.Add(field.ToString());
            if (row.Count > 1 || row[0].Length > 0) rows.Add(row);
        }
        return rows;
    }
}

/// Connecteurs fichier disponibles.
/// IMPORTANT — « amplitude-exemple » est un format FICTIF (séparateur « ; », dates JJ/MM/AAAA, montants à virgule,
/// Latin-1). Il sera remplacé par le format réel fourni par la DSI de BOA-Mali : seule cette configuration changera.
public static class Connectors
{
    private static string[] T(params string[] t) => t;

    private static readonly ConnectorDefinition Generic = new("generique", "Format générique Jatigi", new()
    {
        ["customers"] = new(';', Encoding.UTF8, new()
        {
            ["external_ref"] = new("external_ref", true, T("trim")),
            ["kind"] = new("kind", true, T("upper"), new() { ["PERSON"] = "PERSON", ["COMPANY"] = "COMPANY" }),
            ["first_name"] = new("first_name"),
            ["last_name"] = new("last_name"),
            ["company_name"] = new("company_name"),
            ["birth_date"] = new("birth_date", Transforms: T("date_iso")),
            ["phone"] = new("phone", Transforms: T("phone")),
            ["email"] = new("email", Transforms: T("email")),
            ["branch_code"] = new("branch_code"),
            ["segment"] = new("segment"),
            ["kyc_status"] = new("kyc_status", Transforms: T("upper"), Values: new() { ["PENDING"] = "PENDING", ["VALID"] = "VALID", ["EXPIRED"] = "EXPIRED" }),
        }, "223"),
        ["accounts"] = new(';', Encoding.UTF8, new()
        {
            ["external_ref"] = new("external_ref", true),
            ["customer_ref"] = new("customer_ref", true),
            ["product_code"] = new("product_code", true),
            ["currency"] = new("currency", Transforms: T("upper"), Default: "XOF"),
            ["balance"] = new("balance", Transforms: T("decimal")),
            ["status"] = new("status", true, T("upper"), new() { ["OPEN"] = "OPEN", ["BLOCKED"] = "BLOCKED", ["CLOSED"] = "CLOSED" }),
            ["opened_at"] = new("opened_at", Transforms: T("date_iso")),
        }),
        ["arrears"] = new(';', Encoding.UTF8, new()
        {
            ["account_ref"] = new("account_ref", true),
            ["amount_due"] = new("amount_due", true, T("decimal")),
            ["currency"] = new("currency", Transforms: T("upper"), Default: "XOF"),
            ["days_past_due"] = new("days_past_due", true, T("integer")),
        }),
    });

    private static readonly ConnectorDefinition AmplitudeExample = new("amplitude-exemple", "Amplitude (exemple fictif)", new()
    {
        ["customers"] = new(';', Encoding.Latin1, new()
        {
            ["external_ref"] = new("CLI_NUM", true),
            ["kind"] = new("CLI_TYPE", true, T("upper"), new() { ["P"] = "PERSON", ["M"] = "COMPANY" }),
            ["first_name"] = new("CLI_PRENOM"),
            ["last_name"] = new("CLI_NOM", Transforms: T("upper")),
            ["company_name"] = new("CLI_RAISON_SOCIALE"),
            ["birth_date"] = new("CLI_DATE_NAISS", Transforms: T("date_dmy")),
            ["phone"] = new("CLI_TEL", Transforms: T("phone")),
            ["email"] = new("CLI_EMAIL", Transforms: T("email")),
            ["branch_code"] = new("CLI_AGENCE"),
            ["segment"] = new("CLI_SEGMENT", Transforms: T("upper")),
            ["kyc_status"] = new("CLI_STATUT_KYC", Transforms: T("upper"), Values: new() { ["V"] = "VALID", ["E"] = "EXPIRED", ["A"] = "PENDING" }, Default: "A"),
        }, "223"),
        ["accounts"] = new(';', Encoding.Latin1, new()
        {
            ["external_ref"] = new("CPT_NUM", true),
            ["customer_ref"] = new("CLI_NUM", true),
            ["product_code"] = new("CPT_PRODUIT", true),
            ["currency"] = new("CPT_DEVISE", Transforms: T("upper"), Default: "XOF"),
            ["balance"] = new("CPT_SOLDE", Transforms: T("decimal_fr")),
            ["status"] = new("CPT_ETAT", true, T("upper"), new() { ["OUV"] = "OPEN", ["BLQ"] = "BLOCKED", ["CLO"] = "CLOSED" }),
            ["opened_at"] = new("CPT_DATE_OUV", Transforms: T("date_dmy")),
        }),
        ["arrears"] = new(';', Encoding.Latin1, new()
        {
            ["account_ref"] = new("CPT_NUM", true),
            ["amount_due"] = new("MONTANT_IMPAYE", true, T("decimal_fr")),
            ["currency"] = new("CPT_DEVISE", Transforms: T("upper"), Default: "XOF"),
            ["days_past_due"] = new("NB_JOURS_RETARD", true, T("integer")),
        }),
    });

    public static readonly ConnectorDefinition[] All = [Generic, AmplitudeExample];

    public static ConnectorDefinition? Find(string id) => All.FirstOrDefault(c => c.Id == id);
}
