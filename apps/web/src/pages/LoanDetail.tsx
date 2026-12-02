import { FormEvent, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError, LoanApplication } from '../api';
import { day, LOAN_EVENT, LOAN_PRODUCT, LOAN_STATUS, moment, money, percent } from '../format';
import { hasRole, loadSession } from '../session';
import { LoanInsurance } from './LoanInsurance';

export function LoanDetail() {
  const { id } = useParams();
  const session = loadSession();
  const preparer = hasRole(session, 'charge-clientele', 'jatigi-admin');
  const analyst = hasRole(session, 'analyste-credit');
  const [l, setL] = useState<LoanApplication | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'decide' | 'withdraw' | null>(null);

  useEffect(() => {
    api<LoanApplication>(`/loan-applications/${id}`).then(setL, (e: ApiError) =>
      setError(e.status === 404 ? 'Cette demande n’existe pas dans votre institution.' : e.message),
    );
  }, [id]);

  async function act(path: string, body?: object) {
    setError(null);
    try {
      setL(await api<LoanApplication>(`/loan-applications/${id}/${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}),
      }));
      setMode(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!l) return error ? <p className="notice notice-bad">{error}</p> : <p className="muted">Chargement…</p>;
  const st = LOAN_STATUS[l.status];
  const editable = ['DRAFT', 'SUBMITTED', 'IN_REVIEW'].includes(l.status);
  const missing = l.documents?.filter((d) => d.required && !d.received_at).length ?? 0;

  return (
    <>
      <Link to="/credits" className="back">Retour aux crédits</Link>
      <header className="client-head">
        <div>
          <h1>{LOAN_PRODUCT[l.product]}</h1>
          <p className="muted">
            {l.reference} pour <Link to={`/clients/${l.customer_id}`}>{l.customer_name}</Link>, préparée par {l.created_by}
          </p>
        </div>
        <span className={`tag tag-${st.tone}`}>{st.label}</span>
      </header>

      <section className="figure" aria-label="Montant demandé">
        <p className="figure-value">{money(l.amount, l.currency)}</p>
        <p className="figure-label">
          sur {l.duration_months} mois{l.annual_rate_pct ? `, au taux annuel de ${Number(l.annual_rate_pct).toLocaleString('fr-FR')} %` : ''}
        </p>
      </section>

      {error && <p className="notice notice-bad">{error}</p>}

      <div className="columns even">
        <section className="panel" aria-labelledby="analyse">
          <h2 id="analyse">Capacité de remboursement</h2>
          <dl className="facts">
            <dt>Objet</dt>
            <dd>{l.purpose}</dd>
            <dt>Revenu mensuel</dt>
            <dd>{l.monthly_income ? money(l.monthly_income) : 'Non renseigné'}</dd>
            <dt>Charges actuelles</dt>
            <dd>{money(l.existing_monthly_debt)} par mois</dd>
            <dt>Mensualité estimée</dt>
            <dd>{l.analysis ? `${money(Math.round(l.analysis.installment))} par mois` : 'Taux ou revenu manquant'}</dd>
            <dt>Taux d’endettement</dt>
            <dd><strong>{l.analysis ? percent(l.analysis.ratio) : '—'}</strong></dd>
          </dl>
          <p className="muted small">Mensualité hors assurance et frais. Le seuil acceptable relève de la politique de crédit de l’institution.</p>
        </section>

        <section className="panel" aria-labelledby="pieces">
          <h2 id="pieces">Dossier</h2>
          <ul className="plain-list checklist">
            <li className={l.bic_consent_at ? 'ok' : undefined}>
              <span>
                Consentement du client pour le Bureau d’information sur le crédit
                {l.bic_consent_at && <span className="sub">Recueilli par {l.bic_consent_by}, {moment(l.bic_consent_at)}</span>}
              </span>
              {!l.bic_consent_at && preparer && l.status === 'DRAFT' && (
                <button type="button" className="secondary" onClick={() => act('bic-consent')}>Consentement recueilli</button>
              )}
            </li>
            {l.documents?.map((d) => (
              <li key={d.kind} className={d.received_at ? 'ok' : undefined}>
                <span>
                  {d.label}{!d.required && ' (facultatif)'}
                  {d.received_at && <span className="sub">Reçue par {d.received_by}, {moment(d.received_at)}</span>}
                </span>
                {!d.received_at && editable && (preparer || analyst) && (
                  <button type="button" className="secondary" onClick={() => act(`documents/${d.kind}/received`)}>Marquer reçue</button>
                )}
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section className="panel" aria-labelledby="decision">
        <h2 id="decision">Décision</h2>
        {l.decision_note && (
          <p className="quote">{l.decision_note}<span className="sub">{l.decided_by}, {l.decided_at && day(l.decided_at)}</span></p>
        )}
        {!mode && (
          <div className="actions wrap">
            {l.status === 'DRAFT' && preparer && (
              <button type="button" className="primary" onClick={() => act('submit')} disabled={!l.bic_consent_at || missing > 0}>
                Transmettre à l’analyse
              </button>
            )}
            {l.status === 'DRAFT' && preparer && (!l.bic_consent_at || missing > 0) && (
              <span className="muted small">
                Pour transmettre : {[!l.bic_consent_at && 'consentement BIC', missing > 0 && `${missing} pièce${missing > 1 ? 's' : ''} obligatoire${missing > 1 ? 's' : ''}`].filter(Boolean).join(' et ')}.
              </span>
            )}
            {l.status === 'SUBMITTED' && analyst && <button type="button" className="primary" onClick={() => act('review')}>Commencer l’analyse</button>}
            {l.status === 'IN_REVIEW' && analyst && <button type="button" className="primary" onClick={() => setMode('decide')}>Décider</button>}
            {editable && preparer && <button type="button" className="link-button" onClick={() => setMode('withdraw')}>Abandonner la demande</button>}
            {l.status === 'SUBMITTED' && !analyst && <span className="muted">En attente d’un analyste crédit.</span>}
            {l.status === 'APPROVED' && <span className="muted">À exporter vers le SIB par l’administrateur pour la mise en place.</span>}
          </div>
        )}
        {mode === 'decide' && <DecisionForm onCancel={() => setMode(null)} onSubmit={(decision, note) => act('decision', { decision, note })} />}
        {mode === 'withdraw' && <WithdrawForm onCancel={() => setMode(null)} onSubmit={(reason) => act('withdraw', { reason })} />}
      </section>

      <LoanInsurance loan={l} />

      <section aria-labelledby="hist-credit">
        <h2 id="hist-credit">Historique</h2>
        <ol className="timeline">
          {l.events?.map((e, i) => (
            <li key={i}>
              <p className="timeline-head">{LOAN_EVENT[e.kind as keyof typeof LOAN_EVENT] ?? e.kind}</p>
              {e.text && <p>{e.text}</p>}
              <p className="sub">{e.actor}, {moment(e.at)}</p>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

function DecisionForm({ onSubmit, onCancel }: { onSubmit: (d: 'APPROVED' | 'REJECTED', note: string) => void; onCancel: () => void }) {
  const [decision, setDecision] = useState<'APPROVED' | 'REJECTED'>('APPROVED');
  const [note, setNote] = useState('');
  return (
    <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(decision, note); }}>
      <fieldset>
        <legend>Décision</legend>
        <label className="inline"><input type="radio" checked={decision === 'APPROVED'} onChange={() => setDecision('APPROVED')} /> Accorder</label>
        <label className="inline"><input type="radio" checked={decision === 'REJECTED'} onChange={() => setDecision('REJECTED')} /> Refuser</label>
      </fieldset>
      <label>
        Motivation
        <textarea required rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="actions">
        <button type="submit" className="primary">{decision === 'APPROVED' ? 'Accorder le crédit' : 'Refuser le crédit'}</button>
        <button type="button" className="link-button" onClick={onCancel}>Annuler</button>
      </div>
    </form>
  );
}

function WithdrawForm({ onSubmit, onCancel }: { onSubmit: (reason: string) => void; onCancel: () => void }) {
  const [reason, setReason] = useState('');
  return (
    <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(reason); }}>
      <label>
        Pourquoi la demande est-elle abandonnée ?
        <input required value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <div className="actions">
        <button type="submit" className="primary">Abandonner la demande</button>
        <button type="button" className="link-button" onClick={onCancel}>Annuler</button>
      </div>
    </form>
  );
}
