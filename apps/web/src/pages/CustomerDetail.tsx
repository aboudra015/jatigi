import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Account, api, ApiError, Arrear, Complaint, Customer } from '../api';
import { ACCOUNT_STATUS, ARREAR_STATUS, COMPLAINT_STATUS, customerName, day, KYC, money, moment, phone, RISK } from '../format';
import { hasRole, loadSession } from '../session';
import { ComplaintForm } from './ComplaintForm';
import { KycPanel } from './KycPanel';
import { LoansPanel } from './LoansPanel';
import { PoliciesPanel } from './PoliciesPanel';
import { SalesPanel } from './SalesPanel';

type Detail = Customer & { accounts: Account[] };

export function CustomerDetail() {
  const { id } = useParams();
  const [c, setC] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [arrears, setArrears] = useState<Arrear[]>([]);
  const canConsent = hasRole(loadSession(), 'charge-clientele', 'jatigi-admin');
  const [newComplaint, setNewComplaint] = useState(false);
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    api<Detail>(`/customers/${id}`).then(setC, (e: ApiError) =>
      setError(e.status === 404 ? 'Ce client n’existe pas dans votre institution.' : e.message),
    );
    api<Complaint[]>(`/complaints?filter=all&customerId=${id}`).then(setComplaints, () => setComplaints([]));
    api<Arrear[]>(`/collections?filter=open&customerId=${id}`).then(setArrears, () => setArrears([]));
  }, [id, version]);

  async function setConsent(optIn: boolean) {
    try {
      await api(`/customers/${id}/marketing-consent`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ optIn }) });
      reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (error)
    return (
      <>
        <Link to="/clients" className="back">Retour aux clients</Link>
        <p className="notice notice-bad">{error}</p>
      </>
    );
  if (!c) return <p className="muted">Chargement de la fiche…</p>;

  // Encours en FCFA sur les comptes non clôturés ; les autres devises sont listées à part.
  const live = c.accounts.filter((a) => a.status !== 'CLOSED' && a.balance !== null);
  const liveXof = live.filter((a) => a.currency === 'XOF');
  const xof = liveXof.reduce((s, a) => s + Number(a.balance), 0);
  const kyc = KYC[c.kyc_status];

  return (
    <>
      <Link to="/clients" className="back">Retour aux clients</Link>

      <header className="client-head">
        <div>
          <h1>{customerName(c)}</h1>
          <p className="muted">
            {c.kind === 'COMPANY' ? 'Personne morale' : 'Particulier'}, client n° {c.external_ref}
          </p>
        </div>
        <div className="client-tags">
          <span className={`tag tag-${kyc.tone}`}>{kyc.label}</span>
          {c.risk_level && <span className="tag tag-muted">Risque {RISK[c.risk_level].toLowerCase()}</span>}
        </div>
      </header>

      {arrears.length > 0 && (
        <p className="deadline deadline-late">
          Impayé{arrears.length > 1 ? 's' : ''} en cours :{' '}
          {arrears.map((a, i) => (
            <span key={a.id}>
              {i > 0 && ' ; '}
              <Link to={`/recouvrement/${a.id}`}>{money(a.amount_due, a.currency)} depuis {a.days_past_due} jours</Link> ({ARREAR_STATUS[a.status].label.toLowerCase()})
            </span>
          ))}
        </p>
      )}

      <section className="figure" aria-label="Encours">
        {liveXof.length > 0 ? (
          <>
            <p className="figure-value">{money(xof)}</p>
            <p className="figure-label">
              d’encours sur {liveXof.length} compte{liveXof.length > 1 ? 's actifs' : ' actif'} en francs CFA
            </p>
          </>
        ) : (
          <p className="figure-label">Aucun compte actif en francs CFA.</p>
        )}
      </section>

      <div className="columns">
        <section aria-labelledby="ident">
          <h2 id="ident">Identité et contact</h2>
          <dl className="facts">
            {c.kind === 'PERSON' && (
              <>
                <dt>Date de naissance</dt>
                <dd>{day(c.birth_date)}</dd>
              </>
            )}
            <dt>Téléphone</dt>
            <dd>{c.phone ? <a href={`tel:${c.phone}`}>{phone(c.phone)}</a> : '—'}</dd>
            <dt>E-mail</dt>
            <dd>{c.email ? <a href={`mailto:${c.email}`}>{c.email}</a> : '—'}</dd>
            <dt>Agence</dt>
            <dd>{c.branch_code ?? '—'}</dd>
            <dt>Segment</dt>
            <dd>{c.segment ?? '—'}</dd>
            <dt>Données du SIB au</dt>
            <dd>{day(c.source_updated_at)}</dd>
            <dt>Messages commerciaux</dt>
            <dd>
              {c.marketing_opt_in ? 'Accepte' : 'Pas de consentement'}
              {c.marketing_opt_in_at && <span className="sub">depuis le {moment(c.marketing_opt_in_at)}</span>}
              {canConsent && (
                <button type="button" className="link-button small" onClick={() => setConsent(!c.marketing_opt_in)}>
                  {c.marketing_opt_in ? 'Retirer le consentement' : 'Le client accepte'}
                </button>
              )}
            </dd>
          </dl>
        </section>

        <section aria-labelledby="comptes">
          <h2 id="comptes">Comptes</h2>
          {c.accounts.length === 0 ? (
            <p className="muted">Aucun compte importé pour ce client.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Compte</th>
                    <th scope="col">Statut</th>
                    <th scope="col">Ouvert le</th>
                    <th scope="col" className="num">Solde</th>
                  </tr>
                </thead>
                <tbody>
                  {c.accounts.map((a) => (
                    <tr key={a.id}>
                      <td>
                        {a.product_code}
                        <span className="sub">n°{'\u00a0'}{a.external_ref}</span>
                      </td>
                      <td>
                        <span className={`tag tag-${ACCOUNT_STATUS[a.status].tone}`}>{ACCOUNT_STATUS[a.status].label}</span>
                      </td>
                      <td className="nowrap">{day(a.opened_at)}</td>
                      <td className={`num nowrap${Number(a.balance) < 0 ? ' negative' : ''}`}>{money(a.balance, a.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
      <div className="columns even">
        <KycPanel customer={c} onReviewed={reload} />

        <section aria-labelledby="recl" className="panel">
          <div className="panel-head">
            <h2 id="recl">Réclamations</h2>
            {!newComplaint && (
              <button type="button" className="secondary" onClick={() => setNewComplaint(true)}>
                Nouvelle réclamation
              </button>
            )}
          </div>
          {newComplaint && (
            <ComplaintForm
              customerId={c.id}
              onCancel={() => setNewComplaint(false)}
              onCreated={() => {
                setNewComplaint(false);
                reload();
              }}
            />
          )}
          {complaints.length === 0 && !newComplaint && <p className="muted">Aucune réclamation de ce client.</p>}
          {complaints.length > 0 && (
            <ul className="plain-list">
              {complaints.map((r) => (
                <li key={r.id}>
                  <Link to={`/reclamations/${r.id}`}>{r.subject}</Link>{' '}
                  <span className={`tag tag-${COMPLAINT_STATUS[r.status].tone}`}>{COMPLAINT_STATUS[r.status].label}</span>
                  <span className="sub">{r.reference}, reçue le {day(r.received_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <SalesPanel customer={c} onChanged={reload} />
      <LoansPanel customerId={c.id} />
      <PoliciesPanel customerId={c.id} />
      <p className="muted small">Votre consultation de cette fiche est enregistrée dans le journal d’audit.</p>
    </>
  );
}
