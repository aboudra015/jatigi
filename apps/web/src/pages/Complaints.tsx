import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, Complaint } from '../api';
import { CATEGORY, COMPLAINT_STATUS, day, relativeDays } from '../format';

const FILTERS = [
  { id: 'open', label: 'À traiter' },
  { id: 'overdue', label: 'En retard' },
  { id: 'closed', label: 'Clôturées' },
  { id: 'all', label: 'Toutes' },
] as const;

/** Prochaine échéance à tenir, formulée pour l'agent. */
export function deadline(c: Complaint): { text: string; late: boolean } | null {
  if (c.status === 'NEW') return { text: `Accusé de réception ${c.ack_overdue ? 'dû' : 'à envoyer'} ${relativeDays(c.ack_due_at)}`, late: c.ack_overdue };
  if (c.status === 'ACKNOWLEDGED') return { text: `Réponse ${c.response_overdue ? 'due' : 'attendue'} ${relativeDays(c.response_due_at)}`, late: c.response_overdue };
  return null;
}

export function Complaints() {
  const [params, setParams] = useSearchParams();
  const filter = params.get('filtre') ?? 'open';
  const [rows, setRows] = useState<Complaint[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRows(null);
    api<Complaint[]>(`/complaints?filter=${filter}`).then(setRows, (e: Error) => setError(e.message));
  }, [filter]);

  return (
    <>
      <header className="page-head">
        <h1>Réclamations</h1>
        <p className="muted">Enregistrez une réclamation depuis la fiche du client concerné.</p>
      </header>

      <nav className="tabs" aria-label="Filtrer les réclamations">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setParams({ filtre: f.id })}>
            {f.label}
          </button>
        ))}
      </nav>

      {error && <p className="notice notice-bad">{error}</p>}
      {rows?.length === 0 && (
        <div className="empty">
          <p>{filter === 'overdue' ? 'Aucune réclamation en retard.' : filter === 'open' ? 'Aucune réclamation à traiter.' : 'Aucune réclamation.'}</p>
        </div>
      )}
      {rows && rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Réclamation</th>
                <th scope="col">Client</th>
                <th scope="col">Reçue le</th>
                <th scope="col">Statut</th>
                <th scope="col">Échéance</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const d = deadline(c);
                return (
                  <tr key={c.id}>
                    <td>
                      <Link className="row-link" to={`/reclamations/${c.id}`}>{c.subject}</Link>
                      <span className="sub">{c.reference}, {CATEGORY[c.category as keyof typeof CATEGORY]}</span>
                    </td>
                    <td>
                      <Link to={`/clients/${c.customer_id}`}>{c.customer_name}</Link>
                    </td>
                    <td className="nowrap">{day(c.received_at)}</td>
                    <td><span className={`tag tag-${COMPLAINT_STATUS[c.status].tone}`}>{COMPLAINT_STATUS[c.status].label}</span></td>
                    <td className={d?.late ? 'negative' : undefined}>{d?.text ?? '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
