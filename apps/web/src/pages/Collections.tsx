import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, Arrear } from '../api';
import { ARREAR_STATUS, BUCKET, day, money, phone } from '../format';

const FILTERS = [
  { id: 'open', label: 'En cours' },
  { id: 'broken', label: 'Promesses non tenues' },
  { id: 'escalated', label: 'Contentieux' },
  { id: 'settled', label: 'Régularisés' },
] as const;

type Summary = { bucket: keyof typeof BUCKET; count: number; amount: string; broken: number };

/** Recouvrement amiable : impayés remontés par le SIB, du plus ancien au plus récent. */
export function Collections() {
  const [params, setParams] = useSearchParams();
  const filter = params.get('filtre') ?? 'open';
  const bucket = params.get('tranche');
  const [rows, setRows] = useState<Arrear[] | null>(null);
  const [summary, setSummary] = useState<Summary[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Summary[]>('/collections/summary').then(setSummary, () => setSummary([]));
  }, []);
  useEffect(() => {
    setRows(null);
    api<Arrear[]>(`/collections?filter=${filter}${bucket ? `&bucket=${encodeURIComponent(bucket)}` : ''}`).then(setRows, (e: Error) => setError(e.message));
  }, [filter, bucket]);

  return (
    <>
      <header className="page-head">
        <h1>Recouvrement amiable</h1>
        <p className="muted">Impayés du dernier fichier SIB importé.</p>
      </header>

      <div className="buckets" role="group" aria-label="Impayés en cours par ancienneté">
        {(Object.keys(BUCKET) as (keyof typeof BUCKET)[]).map((b) => {
          const s = summary.find((x) => x.bucket === b);
          return (
            <button key={b} type="button" className={`bucket${b === '90+' ? ' bucket-late' : ''}`} aria-pressed={bucket === b}
              onClick={() => setParams(bucket === b ? { filtre: 'open' } : { filtre: 'open', tranche: b })}>
              <span className="bucket-label">{BUCKET[b]}</span>
              <span className="bucket-amount">{s ? money(s.amount) : '—'}</span>
              <span className="sub">
                {s ? `${s.count} dossier${s.count > 1 ? 's' : ''}` : 'Aucun dossier'}
                {s?.broken ? `, ${s.broken} promesse${s.broken > 1 ? 's' : ''} non tenue${s.broken > 1 ? 's' : ''}` : ''}
              </span>
            </button>
          );
        })}
      </div>

      <nav className="tabs" aria-label="Filtrer les dossiers">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" aria-pressed={filter === f.id && !bucket} onClick={() => setParams({ filtre: f.id })}>{f.label}</button>
        ))}
      </nav>
      {error && <p className="notice notice-bad">{error}</p>}
      {rows?.length === 0 && <div className="empty"><p>Aucun dossier dans cette liste.</p></div>}
      {rows && rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Client</th>
                <th scope="col">Compte</th>
                <th scope="col" className="num">Impayé</th>
                <th scope="col" className="num">Retard</th>
                <th scope="col">Situation</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td>
                    <Link className="row-link" to={`/recouvrement/${a.id}`}>{a.customer_name}</Link>
                    <span className="sub">{phone(a.phone)}{a.assigned_to ? `, suivi par ${a.assigned_to}` : ''}</span>
                  </td>
                  <td>{a.product_code}<span className="sub">n°{' '}{a.account_ref}</span></td>
                  <td className="num nowrap">{money(a.amount_due, a.currency)}</td>
                  <td className={`num nowrap${a.days_past_due > 90 ? ' negative' : ''}`}>{a.days_past_due} j</td>
                  <td>
                    <span className={`tag tag-${a.promise_broken ? 'bad' : ARREAR_STATUS[a.status].tone}`}>
                      {a.promise_broken ? 'Promesse non tenue' : ARREAR_STATUS[a.status].label}
                    </span>
                    {a.status === 'PROMISE' && a.promise_date && <span className="sub">{money(a.promise_amount)} promis pour le {day(a.promise_date)}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
