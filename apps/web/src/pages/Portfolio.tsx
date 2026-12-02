import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AgendaItem, api, Customer, Page } from '../api';
import { customerName, day, KYC, phone, relativeDays } from '../format';
import { loadSession } from '../session';

/** Page d'accueil du chargé de clientèle : ce qu'il a à faire aujourd'hui, puis ses clients. */
export function Portfolio() {
  const [agenda, setAgenda] = useState<AgendaItem[] | null>(null);
  const [mine, setMine] = useState<Page<Customer> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const name = loadSession()?.username;

  const load = () => {
    api<AgendaItem[]>('/agenda').then(setAgenda, (e: Error) => setError(e.message));
    api<Page<Customer>>('/customers?mine=1&pageSize=100').then(setMine, (e: Error) => setError(e.message));
  };
  useEffect(load, []);

  async function done(id: string) {
    try {
      await api(`/interactions/${id}/done`, { method: 'POST' });
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const late = agenda?.filter((a) => a.overdue).length ?? 0;

  return (
    <>
      <header className="page-head">
        <h1>Mon portefeuille</h1>
        {mine && <p className="muted">{mine.total} client{mine.total > 1 ? 's' : ''} confié{mine.total > 1 ? 's' : ''} à {name}</p>}
      </header>
      {error && <p className="notice notice-bad">{error}</p>}

      <section aria-labelledby="todo" className="panel">
        <div className="panel-head">
          <h2 id="todo">À faire</h2>
          {late > 0 && <span className="tag tag-bad">{late} en retard</span>}
        </div>
        {agenda?.length === 0 && <p className="muted">Rien à faire pour l’instant. Les prochaines actions notées sur vos contacts apparaîtront ici.</p>}
        {agenda && agenda.length > 0 && (
          <ul className="plain-list todo">
            {agenda.map((a) => (
              <li key={a.id}>
                <div>
                  <strong>{a.next_action}</strong>
                  <span className={`sub${a.overdue ? ' negative' : ''}`}>
                    <Link to={`/clients/${a.customer_id}`}>{a.customer_name}</Link>, prévu le {day(a.next_action_on)} ({relativeDays(`${a.next_action_on}T12:00:00`)})
                  </span>
                </div>
                <button type="button" className="secondary" onClick={() => done(a.id)}>Marquer comme fait</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="mes-clients">
        <h2 id="mes-clients">Mes clients</h2>
        {mine?.items.length === 0 && (
          <div className="empty">
            <p>Aucun client ne vous est encore affecté. L’administrateur de votre institution affecte les clients depuis leur fiche.</p>
          </div>
        )}
        {mine && mine.items.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Client</th>
                  <th scope="col">Téléphone</th>
                  <th scope="col">Segment</th>
                  <th scope="col">KYC</th>
                </tr>
              </thead>
              <tbody>
                {mine.items.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <Link className="row-link" to={`/clients/${c.id}`}>{customerName(c)}</Link>
                      <span className="sub">n°{' '}{c.external_ref}</span>
                    </td>
                    <td className="nowrap">{phone(c.phone)}</td>
                    <td>{c.segment ?? '—'}</td>
                    <td><span className={`tag tag-${KYC[c.kyc_status].tone}`}>{KYC[c.kyc_status].label}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
