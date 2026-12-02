import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { BUCKET, money, moment } from '../format';

interface Overview {
  branch: string | null;
  generatedAt: string;
  customers: { total: number; new_30d: number; kyc_to_review: number; high_risk: number; opted_in: number; deposits: string };
  sales: { open: number; pipeline: string; won_month: number; won_month_amount: string; win_rate_90d: number | null };
  credit: { in_review: number; approved_month: number; approved_month_amount: string; approval_rate_90d: number | null; decision_days: string | null };
  collections: { buckets: { bucket: keyof typeof BUCKET; count: number; amount: string }[]; count: number; amount: string; broken_promises: number; escalated: number; settled_month: number };
  insurance: { active: number; annual_premiums: string; premiums_due: number; renewals_60d: number; loan_insurance: number; uninsured_loans: number; open: number; open_age_days: number | null; settled_year: string; loss_ratio: number | null };
  complaints: { open: number; overdue: number; ack_overdue: number; in_time_rate_90d: number | null };
  branches: { branch: string; customers: number; deposits: string; pipeline: string; loans_approved: string; arrears: string; policies: number; open_complaints: number }[];
}

const pct = (v: number | null) => (v === null ? '—' : `${v.toLocaleString('fr-FR')} %`);
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('fr-FR')} ${n > 1 ? many : one}`;

/** Points d'attention : ce que la direction doit faire traiter aujourd'hui, avec le lien vers la liste concernée. */
function alerts(d: Overview) {
  const a: { text: string; to: string; level: 'bad' | 'wait' }[] = [];
  if (d.complaints.overdue) a.push({ level: 'bad', to: '/reclamations', text: `${plural(d.complaints.overdue, 'réclamation')} hors délai de réponse` });
  if (d.complaints.ack_overdue) a.push({ level: 'bad', to: '/reclamations', text: `${plural(d.complaints.ack_overdue, 'réclamation')} sans accusé de réception dans le délai` });
  if (d.collections.broken_promises) a.push({ level: 'bad', to: '/recouvrement?filtre=broken', text: `${plural(d.collections.broken_promises, 'promesse')} de paiement non ${d.collections.broken_promises > 1 ? 'tenues' : 'tenue'}` });
  if (d.insurance.renewals_60d) a.push({ level: 'wait', to: '/assurance', text: `${plural(d.insurance.renewals_60d, 'police')} à renouveler sous 60 jours` });
  if (d.insurance.premiums_due) a.push({ level: 'wait', to: '/assurance?onglet=premiums', text: `${plural(d.insurance.premiums_due, 'prime')} à encaisser ou ${d.insurance.premiums_due > 1 ? 'impayées' : 'impayée'}` });
  if (d.insurance.uninsured_loans) a.push({ level: 'wait', to: '/assurance?onglet=bancassurance', text: `${plural(d.insurance.uninsured_loans, 'crédit accordé', 'crédits accordés')} sans assurance emprunteur` });
  if (d.credit.in_review) a.push({ level: 'wait', to: '/credits', text: `${plural(d.credit.in_review, 'demande')} de crédit en attente de décision` });
  if (d.customers.kyc_to_review) a.push({ level: 'wait', to: '/conformite', text: `${plural(d.customers.kyc_to_review, 'dossier')} KYC à revoir` });
  return a;
}

export function Dashboard() {
  const [params, setParams] = useSearchParams();
  const branch = params.get('agence') ?? '';
  const [codes, setCodes] = useState<string[]>([]);
  const [d, setD] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { api<string[]>('/dashboard/branches').then(setCodes, () => setCodes([])); }, []);
  useEffect(() => {
    setD(null);
    api<Overview>(`/dashboard${branch ? `?branch=${encodeURIComponent(branch)}` : ''}`).then(setD, (e: Error) => setError(e.message));
  }, [branch]);

  if (error) return <p className="notice notice-bad">{error}</p>;
  const todo = d ? alerts(d) : [];
  const maxBucket = d ? Math.max(1, ...d.collections.buckets.map((b) => Number(b.amount))) : 1;

  return (
    <>
      <header className="page-head">
        <h1>Pilotage</h1>
        <label className="branch-pick">
          Agence
          <select value={branch} onChange={(e) => setParams(e.target.value ? { agence: e.target.value } : {})}>
            <option value="">Toute l’institution</option>
            {codes.map((c) => <option key={c} value={c}>{c === '—' ? 'Sans agence' : c}</option>)}
          </select>
        </label>
      </header>

      {!d ? <p className="muted">Chargement…</p> : (
        <>
          <section className="attention" aria-labelledby="attention">
            <h2 id="attention">À traiter</h2>
            {todo.length === 0 ? <p className="muted">Rien en retard{branch ? ' dans cette agence' : ''}.</p> : (
              <ul>
                {todo.map((t) => (
                  <li key={t.text} className={`attention-${t.level}`}><Link to={t.to}>{t.text}</Link></li>
                ))}
              </ul>
            )}
          </section>

          <div className="ledger">
            <section aria-labelledby="k-clients">
              <h2 id="k-clients">Clientèle</h2>
              <dl>
                <dt>Clients</dt><dd>{d.customers.total.toLocaleString('fr-FR')}<span className="sub">dont {d.customers.new_30d} nouveaux en 30 jours</span></dd>
                <dt>Dépôts</dt><dd>{money(d.customers.deposits)}<span className="sub">soldes créditeurs du dernier arrêté</span></dd>
                <dt>Risque élevé</dt><dd>{d.customers.high_risk}</dd>
                <dt>Consentement commercial</dt><dd>{pct(d.customers.total ? Math.round((d.customers.opted_in / d.customers.total) * 1000) / 10 : null)}</dd>
              </dl>
            </section>

            <section aria-labelledby="k-ventes">
              <h2 id="k-ventes">Ventes et crédit</h2>
              <dl>
                <dt>Opportunités ouvertes</dt><dd>{d.sales.open}<span className="sub">{money(d.sales.pipeline)} en jeu</span></dd>
                <dt>Gagnées ce mois</dt><dd>{d.sales.won_month}<span className="sub">{d.sales.won_month ? `${money(d.sales.won_month_amount)}, ` : ''}{d.sales.win_rate_90d === null ? 'aucune clôturée sur 90 jours' : `${pct(d.sales.win_rate_90d)} de réussite sur 90 jours`}</span></dd>
                <dt>Crédits accordés ce mois</dt><dd>{money(d.credit.approved_month_amount)}<span className="sub">{plural(d.credit.approved_month, 'dossier')}{d.credit.approval_rate_90d === null ? '' : `, ${pct(d.credit.approval_rate_90d)} d’accord sur 90 jours`}</span></dd>
                <dt>Délai de décision</dt><dd>{d.credit.decision_days === null ? '—' : Number(d.credit.decision_days) < 1 ? 'moins d’un jour' : `${Number(d.credit.decision_days).toLocaleString('fr-FR')} j`}<span className="sub">moyenne sur 90 jours</span></dd>
              </dl>
            </section>

            <section aria-labelledby="k-assurance">
              <h2 id="k-assurance">Assurance</h2>
              <dl>
                <dt>Polices en vigueur</dt><dd>{d.insurance.active}<span className="sub">dont {d.insurance.loan_insurance} assurance{d.insurance.loan_insurance > 1 ? 's' : ''} emprunteur</span></dd>
                <dt>Primes annuelles</dt><dd>{money(d.insurance.annual_premiums)}</dd>
                <dt>Sinistres ouverts</dt><dd>{d.insurance.open}<span className="sub">{d.insurance.open_age_days === null ? 'aucun en cours' : d.insurance.open_age_days < 1 ? 'déclarés aujourd’hui' : `ouverts depuis ${d.insurance.open_age_days} j en moyenne`}</span></dd>
                <dt>Sinistralité</dt><dd>{pct(d.insurance.loss_ratio)}<span className="sub">{money(d.insurance.settled_year)} réglés cette année</span></dd>
              </dl>
            </section>

            <section aria-labelledby="k-service">
              <h2 id="k-service">Qualité de service</h2>
              <dl>
                <dt>Réclamations ouvertes</dt><dd>{d.complaints.open}</dd>
                <dt>Traitées dans le délai</dt><dd>{pct(d.complaints.in_time_rate_90d)}<span className="sub">{d.complaints.in_time_rate_90d === null ? 'aucune close sur 90 jours' : 'réclamations closes sur 90 jours'}</span></dd>
              </dl>
            </section>
          </div>

          <section className="panel" aria-labelledby="k-impayes">
            <div className="panel-head">
              <h2 id="k-impayes">Impayés en cours</h2>
              <Link to="/recouvrement">Voir le recouvrement</Link>
            </div>
            <p><strong>{money(d.collections.amount)}</strong> sur {plural(d.collections.count, 'dossier')} ; {d.collections.escalated} au contentieux, {d.collections.settled_month} régularisé{d.collections.settled_month > 1 ? 's' : ''} ce mois.</p>
            <table className="bars">
              <caption className="sr-only">Montant des impayés par ancienneté</caption>
              <tbody>
                {d.collections.buckets.map((b) => (
                  <tr key={b.bucket}>
                    <th scope="row">{BUCKET[b.bucket]}</th>
                    <td className="bar-cell"><span className={`bar${b.bucket === '90+' ? ' bar-late' : ''}`} style={{ width: `${(Number(b.amount) / maxBucket) * 100}%` }} /></td>
                    <td className="num nowrap">{money(b.amount)}<span className="sub">{b.count ? plural(b.count, 'dossier') : 'aucun'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {d.branches.length > 0 && (
            <section aria-labelledby="k-agences">
              <h2 id="k-agences">Agences</h2>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Agence</th><th scope="col" className="num">Clients</th><th scope="col" className="num">Dépôts</th>
                      <th scope="col" className="num">Opportunités</th><th scope="col" className="num">Crédits accordés (année)</th>
                      <th scope="col" className="num">Impayés</th><th scope="col" className="num">Polices</th><th scope="col" className="num">Réclamations ouvertes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.branches.map((b) => (
                      <tr key={b.branch}>
                        <td><button type="button" className="link-button" onClick={() => setParams({ agence: b.branch })}>{b.branch === '—' ? 'Sans agence' : b.branch}</button></td>
                        <td className="num">{b.customers}</td>
                        <td className="num nowrap">{money(b.deposits)}</td>
                        <td className="num nowrap">{money(b.pipeline)}</td>
                        <td className="num nowrap">{money(b.loans_approved)}</td>
                        <td className={`num nowrap${Number(b.arrears) > 0 ? ' negative' : ''}`}>{money(b.arrears)}</td>
                        <td className="num">{b.policies}</td>
                        <td className="num">{b.open_complaints}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          <p className="muted small">Calculé le {moment(d.generatedAt)} à partir des données Jatigi et du dernier arrêté SIB importé.</p>
        </>
      )}
    </>
  );
}
