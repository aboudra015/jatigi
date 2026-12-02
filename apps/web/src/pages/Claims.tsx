import { FormEvent, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError, Claim } from '../api';
import { CLAIM_EVENT, CLAIM_STATUS, day, money, moment, POLICY_PRODUCT } from '../format';
import { hasRole, loadSession } from '../session';

const FILTERS = [{ id: 'open', label: 'En cours' }, { id: 'closed', label: 'Clos' }, { id: 'all', label: 'Tous' }] as const;

/** Sinistres en cours, du plus ancien au plus récent : l'ancienneté est l'indicateur de service. */
export function Claims() {
  const [params, setParams] = useSearchParams();
  const filter = params.get('filtre') ?? 'open';
  const [rows, setRows] = useState<Claim[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setRows(null);
    api<Claim[]>(`/claims?filter=${filter}`).then(setRows, (e: Error) => setError(e.message));
  }, [filter]);

  return (
    <>
      <header className="page-head">
        <h1>Sinistres</h1>
        <p className="muted">Déclarez un sinistre depuis la police concernée.</p>
      </header>
      <nav className="tabs" aria-label="Filtrer les sinistres">
        {FILTERS.map((f) => <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setParams({ filtre: f.id })}>{f.label}</button>)}
      </nav>
      {error && <p className="notice notice-bad">{error}</p>}
      {rows?.length === 0 && <div className="empty"><p>Aucun sinistre dans cette liste.</p></div>}
      {rows && rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th scope="col">Sinistre</th><th scope="col">Assuré</th><th scope="col" className="num">Estimation</th><th scope="col">Statut</th><th scope="col" className="num">Ouvert depuis</th></tr></thead>
            <tbody>
              {rows.map((k) => (
                <tr key={k.id}>
                  <td><Link className="row-link" to={`/sinistres/${k.id}`}>{k.reference}</Link><span className="sub">{POLICY_PRODUCT[k.product]}, survenu le {day(k.occurred_on)}</span></td>
                  <td><Link to={`/clients/${k.customer_id}`}>{k.customer_name}</Link></td>
                  <td className="num nowrap">{money(k.estimated_amount)}</td>
                  <td><span className={`tag tag-${CLAIM_STATUS[k.status].tone}`}>{CLAIM_STATUS[k.status].label}</span></td>
                  <td className="num nowrap">{['REJECTED', 'SETTLED'].includes(k.status) ? '—' : `${k.age_days} j`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function ClaimDetail() {
  const { id } = useParams();
  const handler = hasRole(loadSession(), 'gestionnaire-sinistres');
  const [k, setK] = useState<Claim | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'decide' | 'settle' | 'note' | null>(null);

  useEffect(() => {
    api<Claim>(`/claims/${id}`).then(setK, (e: ApiError) => setError(e.status === 404 ? 'Ce sinistre n’existe pas dans votre institution.' : e.message));
  }, [id]);

  async function act(path: string, body: object = {}) {
    setError(null);
    try {
      setK(await api<Claim>(`/claims/${id}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
      setMode(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!k) return error ? <p className="notice notice-bad">{error}</p> : <p className="muted">Chargement…</p>;
  return (
    <>
      <Link to="/sinistres" className="back">Retour aux sinistres</Link>
      <header className="client-head">
        <div>
          <h1>Sinistre {k.reference}</h1>
          <p className="muted">
            {POLICY_PRODUCT[k.product]}, <Link to={`/assurance/polices/${k.policy_id}`}>police n°{' '}{k.policy_number}</Link> de <Link to={`/clients/${k.customer_id}`}>{k.customer_name}</Link>
          </p>
        </div>
        <span className={`tag tag-${CLAIM_STATUS[k.status].tone}`}>{CLAIM_STATUS[k.status].label}</span>
      </header>
      {error && <p className="notice notice-bad">{error}</p>}

      <div className="columns">
        <section aria-labelledby="faits">
          <h2 id="faits">Faits</h2>
          <dl className="facts">
            <dt>Survenu le</dt><dd>{day(k.occurred_on)}</dd>
            <dt>Déclaré le</dt><dd>{day(k.declared_at)} par {k.created_by}</dd>
            <dt>Estimation</dt><dd>{money(k.estimated_amount)}</dd>
            {k.settled_amount && (<><dt>Indemnité réglée</dt><dd><strong>{money(k.settled_amount)}</strong></dd></>)}
          </dl>
          <p className="quote">{k.description}</p>
        </section>

        <section aria-labelledby="instruction">
          <h2 id="instruction">Instruction</h2>
          {!mode && (
            <div className="actions wrap">
              {handler && k.status === 'DECLARED' && <button type="button" className="primary" onClick={() => act('review')}>Commencer l’instruction</button>}
              {handler && k.status === 'UNDER_REVIEW' && <button type="button" className="primary" onClick={() => setMode('decide')}>Décider de la prise en charge</button>}
              {handler && k.status === 'ACCEPTED' && <button type="button" className="primary" onClick={() => setMode('settle')}>Enregistrer le règlement</button>}
              <button type="button" className="secondary" onClick={() => setMode('note')}>Ajouter une note</button>
              {!handler && ['DECLARED', 'UNDER_REVIEW', 'ACCEPTED'].includes(k.status) && <span className="muted small">Instruction par le gestionnaire sinistres.</span>}
            </div>
          )}
          {mode === 'decide' && <DecideForm onCancel={() => setMode(null)} onSubmit={(decision, note) => act('decision', { decision, note })} />}
          {mode === 'settle' && <SettleForm estimate={k.estimated_amount} onCancel={() => setMode(null)} onSubmit={(amount, note) => act('settle', { amount, note })} />}
          {mode === 'note' && <NoteForm onCancel={() => setMode(null)} onSubmit={(text) => act('notes', { text })} />}
          <ol className="timeline">
            {k.events?.map((e, i) => (
              <li key={i}>
                <p className="timeline-head">{CLAIM_EVENT[e.kind as keyof typeof CLAIM_EVENT] ?? e.kind}</p>
                {e.text && <p>{e.text}</p>}
                <p className="sub">{e.actor}, {moment(e.at)}</p>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </>
  );
}

function DecideForm({ onSubmit, onCancel }: { onSubmit: (d: 'ACCEPTED' | 'REJECTED', n: string) => void; onCancel: () => void }) {
  const [decision, setDecision] = useState<'ACCEPTED' | 'REJECTED'>('ACCEPTED');
  const [note, setNote] = useState('');
  return (
    <form className="form inset" onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(decision, note); }}>
      <fieldset>
        <legend>Prise en charge</legend>
        <label className="inline"><input type="radio" checked={decision === 'ACCEPTED'} onChange={() => setDecision('ACCEPTED')} /> Accepter</label>
        <label className="inline"><input type="radio" checked={decision === 'REJECTED'} onChange={() => setDecision('REJECTED')} /> Refuser</label>
      </fieldset>
      <label>Motivation<textarea required rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <div className="actions"><button type="submit" className="primary">{decision === 'ACCEPTED' ? 'Accepter la prise en charge' : 'Refuser la prise en charge'}</button><button type="button" className="link-button" onClick={onCancel}>Annuler</button></div>
    </form>
  );
}

function SettleForm({ estimate, onSubmit, onCancel }: { estimate: string | null; onSubmit: (a: number, n: string | null) => void; onCancel: () => void }) {
  const [amount, setAmount] = useState(estimate ? String(Number(estimate)) : '');
  const [note, setNote] = useState('');
  return (
    <form className="form inset" onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(Number(amount.replace(/\s/g, '').replace(',', '.')), note || null); }}>
      <label>Indemnité versée en FCFA<input required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
      <label>Commentaire (facultatif)<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <div className="actions"><button type="submit" className="primary">Enregistrer le règlement</button><button type="button" className="link-button" onClick={onCancel}>Annuler</button></div>
    </form>
  );
}

function NoteForm({ onSubmit, onCancel }: { onSubmit: (t: string) => void; onCancel: () => void }) {
  const [text, setText] = useState('');
  return (
    <form className="form inset" onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(text); }}>
      <label>Note<textarea required rows={2} value={text} onChange={(e) => setText(e.target.value)} /></label>
      <div className="actions"><button type="submit" className="primary">Ajouter la note</button><button type="button" className="link-button" onClick={onCancel}>Annuler</button></div>
    </form>
  );
}
