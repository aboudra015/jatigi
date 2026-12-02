import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, Opportunity, Stage } from '../api';
import { day, money, OPEN_STAGES, PRODUCT, STAGE } from '../format';
import { hasRole, loadSession } from '../session';

/** Pipeline commercial : les opportunités ouvertes par étape, et celles closes ces 30 derniers jours. */
export function Pipeline() {
  const session = loadSession();
  const canSell = hasRole(session, 'charge-clientele', 'jatigi-admin');
  const [mine, setMine] = useState(canSell && !hasRole(session, 'jatigi-admin'));
  const [opps, setOpps] = useState<Opportunity[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lost, setLost] = useState<Opportunity | null>(null);

  const load = () => {
    api<Opportunity[]>(`/opportunities${mine ? '?mine=1' : ''}`).then(setOpps, (e: Error) => setError(e.message));
  };
  useEffect(load, [mine]);

  async function move(o: Opportunity, stage: Stage, lostReason?: string) {
    if (stage === 'LOST' && !lostReason) return setLost(o);
    setError(null);
    try {
      await api(`/opportunities/${o.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stage, lostReason }),
      });
      setLost(null);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const byStage = (s: Stage) => opps?.filter((o) => o.stage === s) ?? [];
  const total = (list: Opportunity[]) => list.reduce((sum, o) => sum + (o.currency === 'XOF' && o.amount ? Number(o.amount) : 0), 0);
  const closed = [...byStage('WON'), ...byStage('LOST')];

  return (
    <>
      <header className="page-head">
        <h1>Ventes</h1>
        <div className="tabs compact" role="group" aria-label="Opportunités affichées">
          <button type="button" aria-pressed={mine} onClick={() => setMine(true)}>Les miennes</button>
          <button type="button" aria-pressed={!mine} onClick={() => setMine(false)}>Toute l’institution</button>
        </div>
      </header>
      {error && <p className="notice notice-bad">{error}</p>}
      {opps?.length === 0 && (
        <div className="empty"><p>Aucune opportunité en cours. Créez-en une depuis la fiche d’un client, rubrique Suivi commercial.</p></div>
      )}

      {lost && <LostForm o={lost} onCancel={() => setLost(null)} onConfirm={(reason) => move(lost, 'LOST', reason)} />}

      {opps && opps.length > 0 && (
        <>
          <div className="board">
            {OPEN_STAGES.map((s) => {
              const list = byStage(s);
              return (
                <section key={s} className="lane" aria-labelledby={`lane-${s}`}>
                  <h2 id={`lane-${s}`}>{STAGE[s]}</h2>
                  <p className="lane-total">
                    {list.length === 0 ? 'Aucune opportunité' : `${list.length} opportunité${list.length > 1 ? 's' : ''}, ${money(total(list))}`}
                  </p>
                  <ul className="plain-list">
                    {list.map((o) => (
                      <li key={o.id} className="card">
                        <p className="card-title">{o.title}</p>
                        <p className="sub">
                          <Link to={`/clients/${o.customer_id}`}>{o.customer_name}</Link>, {PRODUCT[o.product].toLowerCase()}
                        </p>
                        {o.amount && <p className="card-amount">{money(o.amount, o.currency)}</p>}
                        {o.expected_close_on && <p className="sub">Signature visée le {day(o.expected_close_on)}</p>}
                        {!mine && <p className="sub">Suivie par {o.owner}</p>}
                        {canSell && (
                          <label className="stage-select">
                            Étape
                            <select value={o.stage} onChange={(e) => move(o, e.target.value as Stage)}>
                              {Object.entries(STAGE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                            </select>
                          </label>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>

          {closed.length > 0 && (
            <section aria-labelledby="closed" className="spaced">
              <h2 id="closed">Closes ces 30 derniers jours</h2>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th scope="col">Opportunité</th><th scope="col">Issue</th><th scope="col" className="num">Montant</th></tr>
                  </thead>
                  <tbody>
                    {closed.map((o) => (
                      <tr key={o.id}>
                        <td>{o.title}<span className="sub">{o.customer_name}{o.lost_reason ? `, ${o.lost_reason}` : ''}</span></td>
                        <td><span className={`tag tag-${o.stage === 'WON' ? 'good' : 'muted'}`}>{STAGE[o.stage]}</span></td>
                        <td className="num nowrap">{money(o.amount, o.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </>
  );
}

function LostForm({ o, onCancel, onConfirm }: { o: Opportunity; onCancel: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  return (
    <form className="panel form" onSubmit={(e) => { e.preventDefault(); onConfirm(reason); }}>
      <label>
        Pourquoi « {o.title} » est-elle perdue ?
        <input required autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex. offre concurrente moins chère" />
      </label>
      <div className="actions">
        <button type="submit" className="primary">Marquer comme perdue</button>
        <button type="button" className="link-button" onClick={onCancel}>Annuler</button>
      </div>
    </form>
  );
}
