import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, LoanApplication } from '../api';
import { day, LOAN_PRODUCT, LOAN_STATUS, money } from '../format';
import { hasRole, loadSession } from '../session';

const FILTERS = [
  { id: 'open', label: 'En cours' },
  { id: 'review', label: 'À analyser' },
  { id: 'decided', label: 'Décidées' },
  { id: 'all', label: 'Toutes' },
] as const;

export function Loans() {
  const session = loadSession();
  const [params, setParams] = useSearchParams();
  const filter = params.get('filtre') ?? (hasRole(session, 'analyste-credit') ? 'review' : 'open');
  const [rows, setRows] = useState<LoanApplication[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exported, setExported] = useState<string | null>(null);

  const load = () => {
    setRows(null);
    api<LoanApplication[]>(`/loan-applications?filter=${filter}`).then(setRows, (e: Error) => setError(e.message));
  };
  useEffect(load, [filter]);

  // Fichier des crédits accordés : téléchargé avec la session, puis la liste est rechargée.
  async function exportToSib() {
    setError(null);
    const s = loadSession();
    const headers: Record<string, string> = {};
    if (s?.kind === 'keycloak' && s.accessToken) headers.Authorization = `Bearer ${s.accessToken}`;
    if (s?.kind === 'dev') {
      Object.assign(headers, { 'x-dev-user': s.username, 'x-dev-institution': s.institution, 'x-dev-roles': s.roles.join(',') });
      if (s.devToken) headers['x-dev-token'] = s.devToken;
    }
    const res = await fetch('/api/v1/loan-applications/sib-export', { method: 'POST', headers });
    if (!res.ok) return setError((await res.json().catch(() => null))?.message ?? `Erreur ${res.status}`);
    const count = Number(res.headers.get('X-Jatigi-Count') ?? 0);
    if (count === 0) return setExported('Aucun crédit accordé en attente d’envoi au SIB.');
    const url = URL.createObjectURL(await res.blob());
    Object.assign(document.createElement('a'), { href: url, download: `credits_accordes_${new Date().toISOString().slice(0, 10)}.csv` }).click();
    URL.revokeObjectURL(url);
    setExported(`${count} crédit${count > 1 ? 's' : ''} exporté${count > 1 ? 's' : ''} : chargez le fichier dans le SIB pour la mise en place.`);
    load();
  }

  return (
    <>
      <header className="page-head">
        <h1>Crédits</h1>
        {hasRole(session, 'jatigi-admin') && (
          <button type="button" className="secondary" onClick={exportToSib}>Exporter les crédits accordés vers le SIB</button>
        )}
      </header>
      {exported && <p className="notice">{exported}</p>}
      <p className="muted">Créez une demande depuis la fiche du client, rubrique Crédits.</p>

      <nav className="tabs" aria-label="Filtrer les demandes">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setParams({ filtre: f.id })}>{f.label}</button>
        ))}
      </nav>
      {error && <p className="notice notice-bad">{error}</p>}
      {rows?.length === 0 && <div className="empty"><p>Aucune demande dans cette liste.</p></div>}
      {rows && rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Demande</th>
                <th scope="col">Client</th>
                <th scope="col" className="num">Montant</th>
                <th scope="col">Statut</th>
                <th scope="col">Créée le</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((l) => (
                <tr key={l.id}>
                  <td>
                    <Link className="row-link" to={`/credits/${l.id}`}>{LOAN_PRODUCT[l.product]}</Link>
                    <span className="sub">{l.reference}, {l.duration_months} mois</span>
                  </td>
                  <td><Link to={`/clients/${l.customer_id}`}>{l.customer_name}</Link></td>
                  <td className="num nowrap">{money(l.amount, l.currency)}</td>
                  <td><span className={`tag tag-${LOAN_STATUS[l.status].tone}`}>{LOAN_STATUS[l.status].label}</span></td>
                  <td className="nowrap">{day(l.created_at)}<span className="sub">par {l.created_by}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
