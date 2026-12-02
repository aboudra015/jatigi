import { FormEvent, useEffect, useState } from 'react';
import { api, Customer, KycReview } from '../api';
import { day, KYC, moment, RISK } from '../format';
import { hasRole, loadSession } from '../session';

/** Bloc KYC/LBC-FT de la fiche client : état, historique des revues et, pour la conformité, la saisie d'une revue. */
export function KycPanel({ customer, onReviewed }: { customer: Customer; onReviewed: () => void }) {
  const [reviews, setReviews] = useState<KycReview[] | null>(null);
  const [open, setOpen] = useState(false);
  const canReview = hasRole(loadSession(), 'conformite');

  useEffect(() => {
    api<KycReview[]>(`/customers/${customer.id}/kyc-reviews`).then(setReviews, () => setReviews([]));
  }, [customer.id, customer.kyc_reviewed_at]);

  const overdue = customer.kyc_next_review_on && customer.kyc_next_review_on < new Date().toISOString().slice(0, 10);

  return (
    <section aria-labelledby="kyc-title" className="panel">
      <div className="panel-head">
        <h2 id="kyc-title">KYC et LBC/FT</h2>
        {canReview && !open && (
          <button type="button" className="secondary" onClick={() => setOpen(true)}>
            Enregistrer une revue
          </button>
        )}
      </div>
      <dl className="facts">
        <dt>Statut</dt>
        <dd><span className={`tag tag-${KYC[customer.kyc_status].tone}`}>{KYC[customer.kyc_status].label}</span></dd>
        <dt>Niveau de risque</dt>
        <dd>{customer.risk_level ? RISK[customer.risk_level] : 'Non évalué'}</dd>
        <dt>Personne politiquement exposée</dt>
        <dd>{customer.pep ? 'Oui' : 'Non'}</dd>
        <dt>Prochaine revue</dt>
        <dd className={overdue ? 'negative' : undefined}>
          {customer.kyc_next_review_on ? `${day(customer.kyc_next_review_on)}${overdue ? ' (en retard)' : ''}` : 'Jamais revu dans Jatigi'}
        </dd>
      </dl>

      {open && (
        <ReviewForm
          customer={customer}
          onCancel={() => setOpen(false)}
          onSaved={() => {
            setOpen(false);
            onReviewed();
          }}
        />
      )}

      {reviews && reviews.length > 0 && (
        <details className="history">
          <summary>Historique des revues ({reviews.length})</summary>
          <ol className="timeline">
            {reviews.map((r) => (
              <li key={r.id}>
                <p className="timeline-head">
                  {KYC[r.decision].label}, risque {RISK[r.risk_level].toLowerCase()}
                  {r.pep ? ', PPE' : ''}
                </p>
                <p>{r.notes}</p>
                <p className="sub">
                  {r.reviewed_by}, {moment(r.created_at)}. Prochaine revue : {day(r.next_review_on)}.
                </p>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}

function ReviewForm({ customer, onCancel, onSaved }: { customer: Customer; onCancel: () => void; onSaved: () => void }) {
  const [decision, setDecision] = useState<'VALID' | 'PENDING' | 'EXPIRED'>('VALID');
  const [riskLevel, setRisk] = useState(customer.risk_level ?? 'LOW');
  const [pep, setPep] = useState(customer.pep);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/customers/${customer.id}/kyc-reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, riskLevel, pep, notes }),
      });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="form inset" onSubmit={submit}>
      <fieldset>
        <legend>Décision</legend>
        {(['VALID', 'PENDING', 'EXPIRED'] as const).map((d) => (
          <label className="inline" key={d}>
            <input type="radio" name="decision" checked={decision === d} onChange={() => setDecision(d)} />
            {KYC[d].label}
          </label>
        ))}
      </fieldset>
      <label>
        Niveau de risque
        <select value={riskLevel} onChange={(e) => setRisk(e.target.value as typeof riskLevel)}>
          <option value="LOW">Faible</option>
          <option value="MEDIUM">Moyen</option>
          <option value="HIGH">Élevé</option>
        </select>
      </label>
      <label className="inline">
        <input type="checkbox" checked={pep} onChange={(e) => setPep(e.target.checked)} />
        Personne politiquement exposée (revue annuelle)
      </label>
      <label>
        Constat et pièces vérifiées
        <textarea required rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      {error && <p className="notice notice-bad">{error}</p>}
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>
          {busy ? 'Enregistrement…' : 'Enregistrer la revue'}
        </button>
        <button type="button" className="link-button" onClick={onCancel}>
          Annuler
        </button>
      </div>
    </form>
  );
}
