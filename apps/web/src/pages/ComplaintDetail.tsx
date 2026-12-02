import { FormEvent, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError, Complaint } from '../api';
import { CATEGORY, CHANNEL, COMPLAINT_STATUS, day, EVENT, moment } from '../format';
import { deadline } from './Complaints';

export function ComplaintDetail() {
  const { id } = useParams();
  const [c, setC] = useState<Complaint | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Complaint>(`/complaints/${id}`).then(setC, (e: ApiError) =>
      setError(e.status === 404 ? 'Cette réclamation n’existe pas dans votre institution.' : e.message),
    );
  }, [id]);

  async function act(path: string, body?: object) {
    setError(null);
    try {
      setC(
        await api<Complaint>(`/complaints/${id}/${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body ?? {}),
        }),
      );
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  }

  if (!c) return error ? <p className="notice notice-bad">{error}</p> : <p className="muted">Chargement…</p>;
  const open = c.status === 'NEW' || c.status === 'ACKNOWLEDGED';
  const d = deadline(c);

  return (
    <>
      <Link to="/reclamations" className="back">Retour aux réclamations</Link>
      <header className="client-head">
        <div>
          <h1>{c.subject}</h1>
          <p className="muted">
            {c.reference}, reçue le {day(c.received_at)} par {CHANNEL[c.channel as keyof typeof CHANNEL].toLowerCase()} :{' '}
            <Link to={`/clients/${c.customer_id}`}>{c.customer_name}</Link>
          </p>
        </div>
        <span className={`tag tag-${COMPLAINT_STATUS[c.status].tone}`}>{COMPLAINT_STATUS[c.status].label}</span>
      </header>

      {d && <p className={`deadline${d.late ? ' deadline-late' : ''}`}>{d.text}</p>}
      {error && <p className="notice notice-bad">{error}</p>}

      <div className="columns">
        <section aria-labelledby="desc">
          <h2 id="desc">Réclamation</h2>
          <dl className="facts">
            <dt>Catégorie</dt>
            <dd>{CATEGORY[c.category as keyof typeof CATEGORY]}</dd>
            <dt>Suivie par</dt>
            <dd>{c.assigned_to ?? 'Personne pour l’instant'}</dd>
            <dt>Enregistrée par</dt>
            <dd>{c.created_by}</dd>
          </dl>
          <p className="quote">{c.description}</p>
          {c.resolution && (
            <>
              <h2>Réponse apportée</h2>
              <p className="quote">{c.resolution}</p>
            </>
          )}
        </section>

        <section aria-labelledby="suivi">
          <h2 id="suivi">Suivi</h2>
          {open && <Actions c={c} act={act} />}
          <ol className="timeline">
            {c.events?.map((e, i) => (
              <li key={i}>
                <p className="timeline-head">{EVENT[e.kind as keyof typeof EVENT]}{e.kind === 'ASSIGNED' && e.text ? ` ${e.text}` : ''}</p>
                {e.text && e.kind !== 'ASSIGNED' && <p>{e.text}</p>}
                <p className="sub">{e.actor}, {moment(e.at)}</p>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </>
  );
}

function Actions({ c, act }: { c: Complaint; act: (path: string, body?: object) => Promise<boolean> }) {
  const [mode, setMode] = useState<'note' | 'close' | 'assign' | null>(null);
  const [text, setText] = useState('');
  const [outcome, setOutcome] = useState<'RESOLVED' | 'REJECTED'>('RESOLVED');

  async function submit(e: FormEvent) {
    e.preventDefault();
    const ok =
      mode === 'note' ? await act('notes', { text })
      : mode === 'assign' ? await act('assign', { assignee: text })
      : await act('close', { outcome, resolution: text });
    if (ok) {
      setMode(null);
      setText('');
    }
  }

  if (!mode)
    return (
      <div className="actions wrap">
        {c.status === 'NEW' && (
          <button type="button" className="primary" onClick={() => act('acknowledge')}>
            Marquer l’accusé de réception envoyé
          </button>
        )}
        <button type="button" className="secondary" onClick={() => setMode('close')}>Clôturer</button>
        <button type="button" className="secondary" onClick={() => setMode('assign')}>Confier à un collègue</button>
        <button type="button" className="secondary" onClick={() => setMode('note')}>Ajouter une note</button>
      </div>
    );

  return (
    <form className="form inset" onSubmit={submit}>
      {mode === 'close' && (
        <fieldset>
          <legend>Issue</legend>
          <label className="inline">
            <input type="radio" checked={outcome === 'RESOLVED'} onChange={() => setOutcome('RESOLVED')} /> Résolue
          </label>
          <label className="inline">
            <input type="radio" checked={outcome === 'REJECTED'} onChange={() => setOutcome('REJECTED')} /> Non fondée
          </label>
        </fieldset>
      )}
      <label>
        {mode === 'note' ? 'Note interne' : mode === 'assign' ? 'Nom du collègue' : 'Réponse apportée au client'}
        {mode === 'assign' ? (
          <input required value={text} onChange={(e) => setText(e.target.value)} />
        ) : (
          <textarea required rows={3} value={text} onChange={(e) => setText(e.target.value)} />
        )}
      </label>
      <div className="actions">
        <button type="submit" className="primary">
          {mode === 'note' ? 'Ajouter la note' : mode === 'assign' ? 'Confier la réclamation' : 'Clôturer la réclamation'}
        </button>
        <button type="button" className="link-button" onClick={() => setMode(null)}>Annuler</button>
      </div>
    </form>
  );
}
