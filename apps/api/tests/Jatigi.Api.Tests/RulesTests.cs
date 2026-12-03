using System.Text;
using System.Text.Json.Nodes;
using Jatigi.Core;
using Jatigi.Imports;
using Jatigi.Messaging;
using Jatigi.Modules;
using Xunit;

namespace Jatigi.Tests;

public class ConfigTests
{
    private static Dictionary<string, string?> Base(params (string, string)[] more)
    {
        var d = new Dictionary<string, string?> { ["DATABASE_URL"] = "postgres://x", ["AUTH_MODE"] = "dev" };
        foreach (var (k, v) in more) d[k] = v;
        return d;
    }

    [Fact]
    public void RefuseLeModeDevEnProduction() =>
        Assert.Throws<ConfigException>(() => AppConfig.Load(Base(("NODE_ENV", "production"))));

    [Fact]
    public void ExigeUnJetonDevSuffisammentLong() =>
        Assert.Throws<ConfigException>(() => AppConfig.Load(Base(("DEV_AUTH_TOKEN", "court"))));

    [Fact]
    public void AccepteUneAdresseInterneDeDecouverte()
    {
        var c = AppConfig.Load(new Dictionary<string, string?> { ["DATABASE_URL"] = "postgres://x", ["KEYCLOAK_DISCOVERY_URL"] = "http://kc:8080/realms/jatigi/" });
        Assert.Null(c.Auth.Issuer);
        Assert.Equal("http://kc:8080/realms/jatigi/protocol/openid-connect/certs", c.Auth.JwksUrl);
    }

    [Fact]
    public void ChoisitLaPasserelleSelonLesIdentifiants()
    {
        Func<string, string?> Env(params (string, string)[] kv) => k => kv.FirstOrDefault(x => x.Item1 == k).Item2;
        Assert.Equal(MessagingProvider.Simulation, AppConfig.ChooseProvider(Env()));
        Assert.Equal(MessagingProvider.Twilio, AppConfig.ChooseProvider(Env(("TWILIO_ACCOUNT_SID", "AC1"))));
        Assert.Equal(MessagingProvider.Orange, AppConfig.ChooseProvider(Env(("ORANGE_CLIENT_ID", "x"))));
        Assert.Equal(MessagingProvider.Simulation, AppConfig.ChooseProvider(Env(("MESSAGING_PROVIDER", "simulation"), ("TWILIO_ACCOUNT_SID", "AC1"))));
        Assert.Throws<ConfigException>(() => AppConfig.ChooseProvider(Env(("TWILIO_ACCOUNT_SID", "AC1"), ("ORANGE_CLIENT_ID", "x"))));
        Assert.Throws<ConfigException>(() => AppConfig.Load(Base(("TWILIO_ACCOUNT_SID", "AC1"))));
    }

    [Fact]
    public void LitLaPlageSansEnvoi()
    {
        Assert.Equal((21, 8), AppConfig.ParseQuietHours(null));
        Assert.Null(AppConfig.ParseQuietHours("off"));
        Assert.Throws<ConfigException>(() => AppConfig.ParseQuietHours("25-3"));
    }

    [Fact]
    public void ConvertitLesAdressesPostgres()
    {
        var cs = Program.Npgsql("postgres://jatigi:s%40cret@db.example:6543/jatigi");
        Assert.Contains("Host=db.example", cs);
        Assert.Contains("Port=6543", cs);
        Assert.Contains("Password=s@cret", cs);
    }
}

public class MappingTests
{
    private static readonly ConnectorDefinition Amplitude = Connectors.Find("amplitude-exemple")!;
    private static string Sample(string name) => Path.Combine(AppContext.BaseDirectory, "samples", name);

    [Fact]
    public void ConvertitLesDatesEtRefuseLesDatesImpossibles()
    {
        Assert.Equal("1988-04-12", Mapping.ApplyTransform("12/04/1988", "date_dmy", "223"));
        Assert.Equal("2024-02-29", Mapping.ApplyTransform("29/02/2024", "date_dmy", "223"));
        Assert.Contains("date invalide", Assert.Throws<TransformException>(() => Mapping.ApplyTransform("29/02/1990", "date_dmy", "223")).Message);
        Assert.Contains("JJ/MM/AAAA", Assert.Throws<TransformException>(() => Mapping.ApplyTransform("1988-04-12", "date_dmy", "223")).Message);
    }

    [Fact]
    public void LitLesMontantsAuFormatFrancais()
    {
        Assert.Equal("1250000.50", Mapping.ApplyTransform("1 250 000,50", "decimal_fr", "223"));
        Assert.Equal("1250000.50", Mapping.ApplyTransform("1 250 000,50", "decimal_fr", "223"));
        Assert.Equal("-45000.00", Mapping.ApplyTransform("-45 000,00", "decimal_fr", "223"));
        Assert.Throws<TransformException>(() => Mapping.ApplyTransform("abc", "decimal_fr", "223"));
    }

    [Fact]
    public void NormaliseLesTelephonesMaliens()
    {
        Assert.Equal("+22376123456", Mapping.ApplyTransform("76 12 34 56", "phone", "223"));
        Assert.Equal("+22366457890", Mapping.ApplyTransform("+223 66 45 78 90", "phone", "223"));
        Assert.Equal("+22370000000", Mapping.ApplyTransform("0022370000000", "phone", "223"));
        Assert.Equal("+22370000000", Mapping.ApplyTransform("22370000000", "phone", "223"));
        Assert.Equal("+221771234567", Mapping.ApplyTransform("+221 77 123 45 67", "phone", "223"));
        Assert.Throws<TransformException>(() => Mapping.ApplyTransform("123", "phone", "223"));
    }

    private static Dictionary<string, string> BaseRecord() => new()
    {
        ["CLI_NUM"] = "1", ["CLI_TYPE"] = "p", ["CLI_NOM"] = "Traoré", ["CLI_PRENOM"] = "Awa", ["CLI_RAISON_SOCIALE"] = "", ["CLI_DATE_NAISS"] = "",
        ["CLI_TEL"] = "", ["CLI_EMAIL"] = "", ["CLI_AGENCE"] = "AG01", ["CLI_SEGMENT"] = "part", ["CLI_STATUT_KYC"] = "",
    };

    [Fact]
    public void AppliqueCodesMajusculesEtValeursParDefaut()
    {
        var (value, errors) = Mapping.MapRecord(BaseRecord(), Amplitude.Datasets["customers"]);
        Assert.Empty(errors);
        Assert.Equal("PERSON", value!["kind"]);
        Assert.Equal("TRAORÉ", value["last_name"]);
        Assert.Equal("PART", value["segment"]);
        Assert.Equal("PENDING", value["kyc_status"]);
        Assert.Null(value["phone"]);
    }

    [Fact]
    public void SignaleToutesLesErreursDeLaLigne()
    {
        var rec = BaseRecord();
        rec["CLI_NUM"] = "";
        rec["CLI_TYPE"] = "X";
        rec["CLI_EMAIL"] = "pas-un-mail";
        var (value, errors) = Mapping.MapRecord(rec, Amplitude.Datasets["customers"]);
        Assert.Null(value);
        Assert.Equal(3, errors.Count);
        Assert.Contains(errors, e => e.StartsWith("CLI_NUM") && e.Contains("obligatoire"));
        Assert.Contains(errors, e => e.Contains("code inconnu « X »"));
    }

    [Fact]
    public void LitLeFichierClientsLatin1EtIsoleLesLignesEnErreur()
    {
        var parsed = Mapping.ParseFile(File.ReadAllBytes(Sample("amplitude-exemple_CLIENTS_20261201.csv")), Amplitude.Datasets["customers"]);
        Assert.Equal(8, parsed.Total);
        Assert.Equal(["0010001", "0010002", "0010003", "0010006", "0010008"], parsed.Rows.Select(r => r.Value["external_ref"]!).ToArray());
        Assert.Equal("Sahel Négoce SARL", parsed.Rows[2].Value["company_name"]);
        Assert.Equal([5, 6, 8], parsed.Errors.Select(e => e.Line).ToArray());
    }

    [Fact]
    public void RefuseUnFichierDontIlManqueDesColonnes() =>
        Assert.Throws<FileFormatException>(() => Mapping.ParseFile(Encoding.Latin1.GetBytes("CLI_NUM;CLI_NOM\n1;X\n"), Amplitude.Datasets["customers"]));

    [Fact]
    public void LitLesChampsEntreGuillemets()
    {
        var rows = DelimitedReader.Read("a;b\r\n\"x;y\";\"il dit \"\"oui\"\"\"\n\n1;2", ';');
        Assert.Equal(3, rows.Count);
        Assert.Equal(["x;y", "il dit \"oui\""], rows[1].ToArray());
    }
}

public class BusinessRulesTests
{
    [Fact]
    public void CalculeLaMensualiteDunPretAmortissable()
    {
        // 1 200 000 FCFA sur 12 mois à 12 % : mensualité classique de 106 618,55.
        Assert.True(Math.Abs(CreditRules.MonthlyInstallment(1_200_000, 12, 12) - 106_618.55) < 0.01);
        Assert.Equal(100_000, CreditRules.MonthlyInstallment(1_200_000, 12, 0));
    }

    [Fact]
    public void CalculeLeTauxDEndettement()
    {
        var r = CreditRules.DebtRatio(1_200_000, 12, 12, 400_000, 20_000)!;
        Assert.True(Math.Abs(r["ratio"] - (20_000 + 106_618.55) / 400_000) < 1e-4);
        Assert.Null(CreditRules.DebtRatio(1, 1, null, 1, 0));
        Assert.Null(CreditRules.DebtRatio(1, 1, 10, null, 0));
    }

    [Fact]
    public void ExigeLAssuranceDecesInvaliditePourLImmobilierSeulement()
    {
        Assert.True(CreditRules.RequiredDocuments["MORTGAGE"].Single(d => d.Kind == "INSURANCE").Required);
        Assert.False(CreditRules.RequiredDocuments["CONSUMER"].Single(d => d.Kind == "INSURANCE").Required);
    }

    [Fact]
    public void FixeLaProchaineRevueKycSelonLeRisque()
    {
        var s = Settings.Defaults;
        Assert.Equal(36, Kyc.NextReviewMonths("VALID", "LOW", false, s));
        Assert.Equal(24, Kyc.NextReviewMonths("VALID", "MEDIUM", false, s));
        Assert.Equal(12, Kyc.NextReviewMonths("VALID", "HIGH", false, s));
        Assert.Equal(12, Kyc.NextReviewMonths("VALID", "LOW", true, s));
        Assert.Equal(0, Kyc.NextReviewMonths("PENDING", "LOW", false, s));
        Assert.Equal(0, Kyc.NextReviewMonths("EXPIRED", "HIGH", true, s));
    }

    [Fact]
    public void PersonnaliseLesMessagesDeCampagne()
    {
        Assert.Equal("Bonjour Awa TRAORÉ, votre agence vous invite.", Campaigns.Personalize("Bonjour {prenom} {nom}, votre agence vous invite.", "Awa", "TRAORÉ", null));
        Assert.Equal("Bonjour Sahel Négoce SARL,", Campaigns.Personalize("Bonjour {prenom},", null, null, "Sahel Négoce SARL"));
    }

    [Fact]
    public void NettoieLesFiltresDeCampagne()
    {
        var f = Campaigns.CleanFilters(JsonNode.Parse("""{"segments":[" part","PART","prem"],"branches":[]}"""));
        Assert.Equal(["PART", "PREM"], (string[])f["segments"]);
        Assert.False(f.ContainsKey("branches"));
        Assert.Contains("liste de codes", Assert.Throws<BadRequest>(() => Campaigns.CleanFilters(JsonNode.Parse("""{"segments":"PART"}"""))).Message);
        Assert.Contains("PERSON ou COMPANY", Assert.Throws<BadRequest>(() => Campaigns.CleanFilters(JsonNode.Parse("""{"kind":"X"}"""))).Message);
    }

    [Fact]
    public void GardeLaRequeteDesPrimesAnnuellesAligneeSurLesFacteurs()
    {
        foreach (var (freq, factor) in Insurance.AnnualFactor)
            if (factor != 1) Assert.Contains($"WHEN '{freq}' THEN {factor}", Insurance.AnnualSql);
        Assert.Contains("ELSE 1", Insurance.AnnualSql);
        Assert.Equal(Insurance.Frequencies.OrderBy(x => x), Insurance.AnnualFactor.Keys.OrderBy(x => x));
    }

    [Fact]
    public void ArronditLesTauxDuPilotage()
    {
        Assert.Equal(33.3, Dashboard.Rate(1, 3));
        Assert.Equal(100, Dashboard.Rate(2, 2));
        Assert.Null(Dashboard.Rate(0, 0));
    }

    [Fact]
    public void ValideLeCorpsDesRequetes()
    {
        var b = new Body(JsonNode.Parse("""{"name":"  Awa ","n":"12","d":"2026-02-30","e":""}"""));
        Assert.Equal("Awa", b.String("name"));
        Assert.Equal(12, b.OptionalNumber("n", 0, 100));
        Assert.Null(b.OptionalString("e"));
        Assert.Contains("AAAA-MM-JJ", Assert.Throws<BadRequest>(() => b.OptionalDate("d")).Message);
        Assert.Contains("entre 0 et 10000000000000", Assert.Throws<BadRequest>(() => new Body(JsonNode.Parse("""{"n":-1}""")).OptionalNumber("n", 0, 1e13)).Message);
        Assert.Throws<BadRequest>(() => new Body(JsonNode.Parse("[]")));
    }
}

public class MessagingTests
{
    [Fact]
    public void ReconnaitLesMotsDeDesinscription()
    {
        foreach (var t in new[] { "STOP", " stop ", "Arrêt", "ARRET.", "stop pub", "Désabonner" }) Assert.True(Gateways.IsOptOut(t), t);
        foreach (var t in new[] { "Merci", "stop pour aujourd’hui", "Arrêtez de m’appeler le soir" }) Assert.False(Gateways.IsOptOut(t), t);
    }

    [Fact]
    public void AppliqueUnePlageSansEnvoiQuiPasseMinuit()
    {
        DateTime At(int h) => new(2026, 12, 2, h, 30, 0, DateTimeKind.Utc);
        Assert.True(Gateways.InQuietHours((21, 8), "Africa/Bamako", At(22)));
        Assert.True(Gateways.InQuietHours((21, 8), "Africa/Bamako", At(7)));
        Assert.False(Gateways.InQuietHours((21, 8), "Africa/Bamako", At(8)));
        Assert.True(Gateways.InQuietHours((12, 14), "Africa/Bamako", At(13)));
        Assert.False(Gateways.InQuietHours(null, "Africa/Bamako", At(3)));
    }

    [Fact]
    public void NormaliseLesNumerosRecus()
    {
        Assert.Equal("+22376123456", MessagingService.E164("whatsapp:+22376123456"));
        Assert.Equal("+22376123456", MessagingService.E164("0022376123456"));
        Assert.Equal("+22376123456", MessagingService.E164("22376123456"));
    }

    [Fact]
    public void VerifieLaSignatureTwilioEtLitStatutsEtReponses()
    {
        var gw = new TwilioGateway(new TwilioConfig("AC1", "secret", "+15550001111", null, "+15550002222"), new HttpClient());
        var body = new JsonObject { ["MessageSid"] = "SM42", ["MessageStatus"] = "undelivered", ["ErrorCode"] = "30003" };
        var url = "https://jatigi.test/api/v1/messaging/BOA-ML/status";
        var sig = TwilioGateway.Signature("secret", url, body.ToDictionary(kv => kv.Key, kv => kv.Value!.ToString()));
        Assert.True(gw.Verify(new WebhookRequest(url, new Dictionary<string, string> { ["x-twilio-signature"] = sig }, body, null)));
        var tampered = new JsonObject { ["MessageSid"] = "SM42", ["MessageStatus"] = "delivered", ["ErrorCode"] = "30003" };
        Assert.False(gw.Verify(new WebhookRequest(url, new Dictionary<string, string> { ["x-twilio-signature"] = sig }, tampered, null)));
        Assert.False(gw.Verify(new WebhookRequest(url, new Dictionary<string, string>(), body, null)));
        var status = Assert.Single(gw.ParseStatus(new WebhookRequest(url, new Dictionary<string, string>(), body, null)));
        Assert.Equal(new StatusUpdate("SM42", "FAILED", "Twilio 30003"), status);
        var inbound = Assert.Single(gw.ParseInbound(new WebhookRequest(url, new Dictionary<string, string>(),
            new JsonObject { ["From"] = "whatsapp:+22376123456", ["Body"] = "STOP" }, null)));
        Assert.Equal(new InboundText("+22376123456", "STOP"), inbound);
        Assert.Equal(["SMS", "WHATSAPP"], gw.Channels);
    }

    [Fact]
    public void LaSimulationRefuseLesNumerosEn99()
    {
        var sim = new SimulationGateway("jeton-de-rappel-pour-les-tests");
        Assert.True(Assert.ThrowsAsync<GatewayException>(() => sim.Send(new OutboundMessage("+22370000099", "x", "SMS"))).Result.Permanent);
        Assert.StartsWith("sim-", sim.Send(new OutboundMessage("+22370000001", "x", "SMS")).Result);
        Assert.False(sim.Verify(new WebhookRequest("", new Dictionary<string, string>(), [], "mauvais")));
    }

    [Fact]
    public void LitLesAccusesOrange()
    {
        var gw = new OrangeGateway(new OrangeConfig("id", "sec", "2230000", "BOA Mali"), "jeton", new HttpClient());
        var body = JsonNode.Parse("""{"deliveryInfoNotification":{"callbackData":"ref-1","deliveryInfo":{"deliveryStatus":"DeliveredToTerminal"}}}""")!.AsObject();
        Assert.Equal(new StatusUpdate("ref-1", "DELIVERED"), Assert.Single(gw.ParseStatus(new WebhookRequest("", new Dictionary<string, string>(), body, null))));
        Assert.Empty(gw.ParseInbound(new WebhookRequest("", new Dictionary<string, string>(), body, null)));
    }
}

public class SqlParameterTests
{
    [Fact]
    public void EnvoieLesParametresEnTexteCommePg()
    {
        Assert.Equal("10000000000000", Sql.ToText(1e13));
        Assert.Equal("1200000", Sql.ToText(1_200_000d));
        Assert.Equal("0.5", Sql.ToText(0.5));
        Assert.Equal("true", Sql.ToText(true));
        Assert.Equal("{\"PART\",\"A\\\"B\"}", Sql.ToText(new[] { "PART", "A\"B" }));
        Assert.Null(Sql.ToText(null));
    }
}
