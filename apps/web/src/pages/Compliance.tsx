import { FormEvent, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, WorklistItem } from '../api';
import { customerName, day, KYC, KYC_REASON, RISK } from '../format';
import { loadSession } from '../session';

/** Espace conformité : dossiers KYC à traiter et export des réclamations. */
export function Compliance() {
  const [rows, setRows] = useState<WorklistItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<WorklistItem[]>('/kyc/worklist').then(setRows, (e: Error) => setError(e.message));
  }, []);

  return (
    <>
      <header className="page-head">
        <h1>Conformité</h1>
        {rows && <p className="muted">{rows.length} dossier{rows.length > 1 ? 's' : ''} KYC à traiter</p>}
      </header>
      {error && <p className="notice notice-bad">{error}</p>}

      <section aria-labelledby="kyc-list">
        <h2 id="kyc-list">Dossiers KYC à traiter</h2>
        {rows?.length === 0 && <div className="empty"><p>Aucun dossier KYC à traiter : toutes les revues sont à jour.</p></div>}
        {rows && rows.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Client</th>
                  <th scope="col">Motif</th>
                  <th scope="col">Statut</th>
                  <th scope="col">Risque</th>
                  <th scope="col">Prochaine revue</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link className="row-link" to={`/clients/${r.id}`}>{customerName(r)}</Link>
                      <span className="sub">n°{' '}{r.external_ref}{r.pep ? ', PPE' : ''}</span>
                    </td>
                    <td>{KYC_REASON[r.reason]}</td>
                    <td><span className={`tag tag-${KYC[r.kyc_status].tone}`}>{KYC[r.kyc_status].label}</span></td>
                    <td>{r.risk_level ? RISK[r.risk_level] : 'Non évalué'}</td>
                    <td className="nowrap">{day(r.kyc_next_review_on)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ComplaintsExport />
    </>
  );
}

function ComplaintsExport() {
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [error, setError] = useState<string | null>(null);

  // Téléchargement authentifié : le fichier est récupéré avec la session puis proposé au navigateur.
  async function download(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const s = loadSession();
    const headers: Record<string, string> = {};
    if (s?.kind === 'keycloak' && s.accessToken) headers.Authorization = `Bearer ${s.accessToken}`;
    if (s?.kind === 'dev') {
      Object.assign(headers, { 'x-dev-user': s.username, 'x-dev-institution': s.institution, 'x-dev-roles': s.roles.join(',') });
      if (s.devToken) headers['x-dev-token'] = s.devToken;
    }
    const res = await fetch(`/api/v1/complaints/export.csv?from=${from}&to=${to}`, { headers });
    if (!res.ok) {
      setError((await res.json().catch(() => null))?.message ?? `Erreur ${res.status}`);
      return;
    }
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: `reclamations_${from}_${to}.csv` });
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section aria-labelledby="export" className="panel spaced">
      <h2 id="export">Exporter les réclamations</h2>
      <p className="muted">Fichier CSV pour Excel : délais d’accusé et de réponse tenus ou non, par réclamation reçue sur la période.</p>
      <form className="export" onSubmit={download}>
        <label>Du <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} required /></label>
        <label>Au <input type="date" value={to} onChange={(e) => setTo(e.target.value)} required /></label>
        <button type="submit" className="primary">Télécharger le fichier</button>
      </form>
      {error && <p className="notice notice-bad">{error}</p>}
    </section>
  );
}
