import { FormEvent, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError, Arrear } from '../api';
import { ARREAR_STATUS, COLLECTION_ACTION, day, money, moment, phone } from '../format';
import { hasRole, loadSession } from '../session';

export function CollectionDetail() {
  const { id } = useParams();
  const canAct = hasRole(loadSession(), 'charge-clientele', 'jatigi-admin');
  const [a, setA] = useState<Arrear | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'action' | 'escalate' | null>(null);

  useEffect(() => {
    api<Arrear>(`/collections/${id}`).then(setA, (e: ApiError) => setError(e.status === 404 ? 'Ce dossier n’existe pas dans votre institution.' : e.message));
  }, [id]);

  async function post(path: string, body: object) {
    setError(null);
    try {
      setA(await api<Arrear>(`/collections/${id}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
      setMode(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!a) return error ? <p className="notice notice-bad">{error}</p> : <p className="muted">Chargement…</p>;
  const open = a.status === 'OPEN' || a.status === 'PROMISE';
  const st = a.promise_broken ? { label: 'Promesse non tenue', tone: 'bad' } : ARREAR_STATUS[a.status];

  return (
    <>
      <Link to="/recouvrement" className="back">Retour au recouvrement</Link>
      <header className="client-head">
        <div>
          <h1>{a.customer_name}</h1>
          <p className="muted">
            Compte {a.product_code} n°{' '}{a.account_ref}, <Link to={`/clients/${a.customer_id}`}>voir la fiche client</Link>
          </p>
        </div>
        <span className={`tag tag-${st.tone}`}>{st.label}</span>
      </header>

      <section className="figure" aria-label="Montant impayé">
        <p className="figure-value">{money(a.amount_due, a.currency)}</p>
        <p className="figure-label">impayés depuis {a.days_past_due} jours, selon le SIB</p>
      </section>
      {a.status === 'PROMISE' && a.promise_date && (
        <p className={`deadline${a.promise_broken ? ' deadline-late' : ''}`}>
          {money(a.promise_amount)} promis pour le {day(a.promise_date)}{a.promise_broken ? ' : promesse non tenue' : ''}
        </p>
      )}
      {error && <p className="notice notice-bad">{error}</p>}

      <div className="columns">
        <section aria-labelledby="contact">
          <h2 id="contact">Joindre le client</h2>
          <dl className="facts">
            <dt>Téléphone</dt>
            <dd>{a.phone ? <a href={`tel:${a.phone}`}>{phone(a.phone)}</a> : '—'}</dd>
            <dt>Chargé</dt>
            <dd>{a.assigned_to ?? 'Non affecté'}</dd>
            <dt>Impayé connu depuis</dt>
            <dd>{day(a.first_seen_at)}</dd>
          </dl>
        </section>

        <section aria-labelledby="relances">
          <h2 id="relances">Relances</h2>
          {open && canAct && !mode && (
            <div className="actions wrap">
              <button type="button" className="primary" onClick={() => setMode('action')}>Noter une relance ou une promesse</button>
              <button type="button" className="secondary" onClick={() => setMode('escalate')}>Transmettre au contentieux</button>
            </div>
          )}
          {mode === 'action' && <ActionForm onCancel={() => setMode(null)} onSubmit={(b) => post('actions', b)} />}
          {mode === 'escalate' && <EscalateForm onCancel={() => setMode(null)} onSubmit={(reason) => post('escalate', { reason })} />}
          {a.actions?.length === 0 && <p className="muted">Aucune relance pour l’instant.</p>}
          <ol className="timeline">
            {a.actions?.map((x, i) => (
              <li key={i}>
                <p className="timeline-head">{COLLECTION_ACTION[x.kind as keyof typeof COLLECTION_ACTION]}</p>
                {x.promise_amount && <p>{money(x.promise_amount)} promis pour le {day(x.promise_date)}</p>}
                {x.text && <p>{x.text}</p>}
                <p className="sub">{x.actor}, {moment(x.at)}</p>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </>
  );
}

function ActionForm({ onSubmit, onCancel }: { onSubmit: (b: object) => void; onCancel: () => void }) {
  const [kind, setKind] = useState('CALL');
  const [text, setText] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const promise = kind === 'PROMISE';
  function submit(e: FormEvent) {
    e.preventDefault();
    onSubmit({ kind, text: text || null, promiseAmount: promise ? Number(amount.replace(/\s/g, '').replace(',', '.')) : null, promiseDate: promise ? date : null });
  }
  return (
    <form className="form inset" onSubmit={submit}>
      <label>
        Type
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          {(['CALL', 'SMS', 'VISIT', 'LETTER', 'PROMISE', 'NOTE'] as const).map((k) => <option key={k} value={k}>{COLLECTION_ACTION[k]}</option>)}
        </select>
      </label>
      {promise && (
        <div className="two">
          <label>Montant promis en FCFA<input required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
          <label>Pour le<input required type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        </div>
      )}
      <label>
        {promise ? 'Commentaire (facultatif)' : 'Ce qui s’est passé'}
        <textarea required={!promise} rows={2} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="actions">
        <button type="submit" className="primary">{promise ? 'Enregistrer la promesse' : 'Enregistrer la relance'}</button>
        <button type="button" className="link-button" onClick={onCancel}>Annuler</button>
      </div>
    </form>
  );
}

function EscalateForm({ onSubmit, onCancel }: { onSubmit: (reason: string) => void; onCancel: () => void }) {
  const [reason, setReason] = useState('');
  return (
    <form className="form inset" onSubmit={(e) => { e.preventDefault(); onSubmit(reason); }}>
      <label>Motif de la transmission<textarea required rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <div className="actions">
        <button type="submit" className="primary">Transmettre au contentieux</button>
        <button type="button" className="link-button" onClick={onCancel}>Annuler</button>
      </div>
    </form>
  );
}
