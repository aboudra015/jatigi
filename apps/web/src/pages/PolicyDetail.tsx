import { FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, Claim, Policy } from '../api';
import { CLAIM_STATUS, day, FREQUENCY, money, POLICY_PRODUCT, PREMIUM_STATUS } from '../format';
import { hasRole, loadSession } from '../session';

const json = (body: object): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export function PolicyDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const session = loadSession();
  const seller = hasRole(session, 'charge-clientele', 'jatigi-admin');
  const canDeclare = hasRole(session, 'charge-clientele', 'jatigi-admin', 'gestionnaire-sinistres');
  const [p, setP] = useState<Policy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'renew' | 'claim' | 'cancel' | null>(null);

  useEffect(() => {
    api<Policy>(`/policies/${id}`).then(setP, (e: ApiError) => setError(e.status === 404 ? 'Cette police n’existe pas dans votre institution.' : e.message));
  }, [id]);

  async function act(path: string, body: object) {
    setError(null);
    try {
      const res = await api<Policy | Claim>(path, json(body));
      if (path === '/claims') return navigate(`/sinistres/${res.id}`);
      setP(res as Policy);
      setMode(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!p) return error ? <p className="notice notice-bad">{error}</p> : <p className="muted">Chargement…</p>;
  const active = p.status === 'ACTIVE';

  return (
    <>
      <Link to="/assurance" className="back">Retour à l’assurance</Link>
      <header className="client-head">
        <div>
          <h1>{POLICY_PRODUCT[p.product]}</h1>
          <p className="muted">Police n°{' '}{p.policy_number} de <Link to={`/clients/${p.customer_id}`}>{p.customer_name}</Link></p>
        </div>
        <span className={`tag tag-${active ? PREMIUM_STATUS[p.premium_status].tone : 'muted'}`}>{active ? PREMIUM_STATUS[p.premium_status].label : p.status === 'CANCELLED' ? 'Résiliée' : 'Suspendue'}</span>
      </header>

      {active && p.days_to_end <= 60 && (
        <p className={`deadline${p.days_to_end < 0 ? ' deadline-late' : ''}`}>
          {p.days_to_end < 0 ? `Échue depuis ${-p.days_to_end} jours : à renouveler ou à clôturer.` : `Arrive à échéance dans ${p.days_to_end} jours : proposez le renouvellement.`}
        </p>
      )}
      {error && <p className="notice notice-bad">{error}</p>}

      <div className="columns">
        <section aria-labelledby="garanties">
          <h2 id="garanties">Contrat</h2>
          <dl className="facts">
            <dt>Période</dt><dd>du {day(p.start_date)} au {day(p.end_date)}</dd>
            <dt>Prime</dt><dd>{money(p.premium_amount, p.currency)} {FREQUENCY[p.premium_frequency]}</dd>
            <dt>Capital assuré</dt><dd>{p.insured_amount ? money(p.insured_amount, p.currency) : '—'}</dd>
            <dt>Distribuée par</dt><dd>{p.intermediary_name ?? 'Vente directe'}</dd>
            {p.loan_application_id && (<><dt>Crédit couvert</dt><dd><Link to={`/credits/${p.loan_application_id}`}>Voir le crédit</Link></dd></>)}
          </dl>
        </section>

        <section aria-labelledby="actions-police">
          <h2 id="actions-police">Gestion</h2>
          {active && !mode && (
            <div className="actions wrap">
              {canDeclare && <button type="button" className="primary" onClick={() => setMode('claim')}>Déclarer un sinistre</button>}
              {seller && <button type="button" className="secondary" onClick={() => setMode('renew')}>Renouveler</button>}
              {seller && p.premium_status !== 'UP_TO_DATE' && <button type="button" className="secondary" onClick={() => act(`/policies/${p.id}/premium-status`, { premiumStatus: 'UP_TO_DATE' })}>Prime encaissée</button>}
              {seller && p.premium_status === 'UP_TO_DATE' && <button type="button" className="secondary" onClick={() => act(`/policies/${p.id}/premium-status`, { premiumStatus: 'DUE' })}>Prime à encaisser</button>}
              {seller && p.premium_status === 'DUE' && <button type="button" className="secondary" onClick={() => act(`/policies/${p.id}/premium-status`, { premiumStatus: 'UNPAID' })}>Prime impayée</button>}
              {hasRole(session, 'jatigi-admin') && <button type="button" className="link-button" onClick={() => setMode('cancel')}>Résilier</button>}
            </div>
          )}
          {mode === 'renew' && <RenewForm current={p.end_date} onCancel={() => setMode(null)} onSubmit={(endDate) => act(`/policies/${p.id}/renew`, { endDate })} />}
          {mode === 'claim' && <ClaimForm onCancel={() => setMode(null)} onSubmit={(b) => act('/claims', { policyId: p.id, ...b })} />}
          {mode === 'cancel' && <CancelForm onCancel={() => setMode(null)} onSubmit={(reason) => act(`/policies/${p.id}/cancel`, { reason })} />}

          <h3 className="spaced-sm">Sinistres</h3>
          {p.claims?.length === 0 && <p className="muted">Aucun sinistre sur cette police.</p>}
          <ul className="plain-list">
            {p.claims?.map((k) => (
              <li key={k.id}>
                <Link to={`/sinistres/${k.id}`}>{k.reference}, survenu le {day(k.occurred_on)}</Link>{' '}
                <span className={`tag tag-${CLAIM_STATUS[k.status].tone}`}>{CLAIM_STATUS[k.status].label}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}

function RenewForm({ current, onSubmit, onCancel }: { current: string; onSubmit: (d: string) => void; onCancel: () => void }) {
  const next = new Date(`${current}T12:00:00`);
  next.setFullYear(next.getFullYear() + 1);
  const [date, setDate] = useState(next.toISOString().slice(0, 10));
  return (
    <form className="form inset" onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(date); }}>
      <label>Nouvelle échéance<input type="date" required min={current} value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <div className="actions"><button type="submit" className="primary">Renouveler la police</button><button type="button" className="link-button" onClick={onCancel}>Annuler</button></div>
    </form>
  );
}

function ClaimForm({ onSubmit, onCancel }: { onSubmit: (b: object) => void; onCancel: () => void }) {
  const [occurredOn, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  return (
    <form className="form inset" onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit({ occurredOn, description, estimatedAmount: amount ? Number(amount.replace(/\s/g, '').replace(',', '.')) : null }); }}>
      <div className="two">
        <label>Date du sinistre<input type="date" required max={new Date().toISOString().slice(0, 10)} value={occurredOn} onChange={(e) => setDate(e.target.value)} /></label>
        <label>Montant estimé en FCFA (facultatif)<input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
      </div>
      <label>Circonstances<textarea required rows={3} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
      <div className="actions"><button type="submit" className="primary">Déclarer le sinistre</button><button type="button" className="link-button" onClick={onCancel}>Annuler</button></div>
    </form>
  );
}

function CancelForm({ onSubmit, onCancel }: { onSubmit: (r: string) => void; onCancel: () => void }) {
  const [reason, setReason] = useState('');
  return (
    <form className="form inset" onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(reason); }}>
      <label>Motif de la résiliation<input required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <div className="actions"><button type="submit" className="primary">Résilier la police</button><button type="button" className="link-button" onClick={onCancel}>Annuler</button></div>
    </form>
  );
}
