import { FormEvent, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, BancassuranceOpportunity, Intermediary, Policy } from '../api';
import { day, FREQUENCY, INTERMEDIARY_KIND, LOAN_PRODUCT, money, POLICY_PRODUCT, PREMIUM_STATUS } from '../format';
import { hasRole, loadSession } from '../session';

const TABS = [
  { id: 'renewals', label: 'Renouvellements' },
  { id: 'premiums', label: 'Primes à encaisser' },
  { id: 'active', label: 'Polices en vigueur' },
  { id: 'bancassurance', label: 'Bancassurance' },
  { id: 'intermediaries', label: 'Intermédiaires' },
] as const;

/** Assurance : ce qui arrive à échéance, ce qui reste à encaisser, le portefeuille et le réseau. */
export function Insurance() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('onglet') ?? 'renewals';
  return (
    <>
      <header className="page-head">
        <h1>Assurance</h1>
        <p className="muted">Souscrivez une police depuis la fiche du client, rubrique Assurance.</p>
      </header>
      <nav className="tabs" aria-label="Vues de l’assurance">
        {TABS.map((t) => (
          <button key={t.id} type="button" aria-pressed={tab === t.id} onClick={() => setParams({ onglet: t.id })}>{t.label}</button>
        ))}
      </nav>
      {tab === 'bancassurance' ? <Bancassurance /> : tab === 'intermediaries' ? <Intermediaries /> : <PolicyList filter={tab} />}
    </>
  );
}

export function PolicyRows({ rows, showCustomer = true }: { rows: Policy[]; showCustomer?: boolean }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">Police</th>
            {showCustomer && <th scope="col">Assuré</th>}
            <th scope="col" className="num">Prime</th>
            <th scope="col">Échéance</th>
            <th scope="col">Primes</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id}>
              <td>
                <Link className="row-link" to={`/assurance/polices/${p.id}`}>{POLICY_PRODUCT[p.product]}</Link>
                <span className="sub">n°{' '}{p.policy_number}{p.intermediary_name ? `, ${p.intermediary_name}` : ''}</span>
              </td>
              {showCustomer && <td><Link to={`/clients/${p.customer_id}`}>{p.customer_name}</Link></td>}
              <td className="num nowrap">{money(p.premium_amount, p.currency)}<span className="sub">{FREQUENCY[p.premium_frequency]}</span></td>
              <td className={`nowrap${p.status === 'ACTIVE' && p.days_to_end < 0 ? ' negative' : ''}`}>
                {day(p.end_date)}
                {p.status === 'ACTIVE' && p.days_to_end <= 60 && (
                  <span className="sub">{p.days_to_end < 0 ? `échue depuis ${-p.days_to_end} j` : `dans ${p.days_to_end} j`}</span>
                )}
                {p.status !== 'ACTIVE' && <span className="sub">{p.status === 'CANCELLED' ? 'Résiliée' : 'Suspendue'}</span>}
              </td>
              <td><span className={`tag tag-${PREMIUM_STATUS[p.premium_status].tone}`}>{PREMIUM_STATUS[p.premium_status].label}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PolicyList({ filter }: { filter: string }) {
  const [rows, setRows] = useState<Policy[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setRows(null);
    api<Policy[]>(`/policies?filter=${filter}`).then(setRows, (e: Error) => setError(e.message));
  }, [filter]);
  if (error) return <p className="notice notice-bad">{error}</p>;
  if (!rows) return <p className="muted">Chargement…</p>;
  if (!rows.length) {
    return (
      <div className="empty">
        <p>{filter === 'renewals' ? 'Aucune police n’arrive à échéance dans les 60 jours.' : filter === 'premiums' ? 'Toutes les primes sont à jour.' : 'Aucune police en vigueur.'}</p>
      </div>
    );
  }
  return <PolicyRows rows={rows} />;
}

function Bancassurance() {
  const [rows, setRows] = useState<BancassuranceOpportunity[] | null>(null);
  useEffect(() => {
    api<BancassuranceOpportunity[]>('/bancassurance/opportunities').then(setRows, () => setRows([]));
  }, []);
  if (!rows) return <p className="muted">Chargement…</p>;
  return (
    <>
      <p>Crédits accordés sans assurance emprunteur. Ouvrez le crédit pour proposer la couverture au client.</p>
      {rows.length === 0 ? (
        <div className="empty"><p>Tous les crédits accordés sont couverts.</p></div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th scope="col">Crédit</th><th scope="col">Client</th><th scope="col" className="num">Capital à couvrir</th></tr></thead>
            <tbody>
              {rows.map((o) => (
                <tr key={o.id}>
                  <td><Link className="row-link" to={`/credits/${o.id}`}>{LOAN_PRODUCT[o.product]}</Link><span className="sub">{o.reference}, {o.duration_months} mois</span></td>
                  <td><Link to={`/clients/${o.customer_id}`}>{o.customer_name}</Link></td>
                  <td className="num nowrap">{money(o.amount, o.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Intermediaries() {
  const isAdmin = hasRole(loadSession(), 'jatigi-admin');
  const [rows, setRows] = useState<Intermediary[] | null>(null);
  const [adding, setAdding] = useState(false);
  const load = () => api<Intermediary[]>('/intermediaries').then(setRows, () => setRows([]));
  useEffect(() => { load(); }, []);
  return (
    <>
      {isAdmin && !adding && <p><button type="button" className="secondary" onClick={() => setAdding(true)}>Ajouter un intermédiaire</button></p>}
      {adding && <IntermediaryForm onDone={() => { setAdding(false); load(); }} onCancel={() => setAdding(false)} />}
      {rows?.length === 0 && !adding && <div className="empty"><p>Aucun intermédiaire enregistré.</p></div>}
      {rows && rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th scope="col">Intermédiaire</th><th scope="col" className="num">Polices en vigueur</th><th scope="col" className="num">Primes annuelles</th><th scope="col" className="num">Commission estimée</th></tr>
            </thead>
            <tbody>
              {rows.map((i) => (
                <tr key={i.id}>
                  <td><strong>{i.name}</strong><span className="sub">{INTERMEDIARY_KIND[i.kind]}, code {i.code}, {Number(i.commission_rate_pct).toLocaleString('fr-FR')} %</span></td>
                  <td className="num">{i.policies}</td>
                  <td className="num nowrap">{money(i.annual_premiums)}</td>
                  <td className="num nowrap">{money(i.estimated_commission)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function IntermediaryForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Intermediary['kind']>('GENERAL_AGENT');
  const [rate, setRate] = useState('');
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/intermediaries', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name, kind, commissionRatePct: rate ? Number(rate.replace(',', '.')) : null }) });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <form className="panel form" onSubmit={submit}>
      <div className="two">
        <label>Nom<input required value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>Code<input required maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} /></label>
        <label>Type<select value={kind} onChange={(e) => setKind(e.target.value as Intermediary['kind'])}>{Object.entries(INTERMEDIARY_KIND).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>Taux de commission en %<input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} /></label>
      </div>
      {error && <p className="notice notice-bad">{error}</p>}
      <div className="actions"><button type="submit" className="primary">Ajouter l’intermédiaire</button><button type="button" className="link-button" onClick={onCancel}>Annuler</button></div>
    </form>
  );
}
