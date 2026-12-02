import { FormEvent, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, LoanApplication, Policy } from '../api';
import { day, FREQUENCY, money } from '../format';
import { hasRole, loadSession } from '../session';
import { useIntermediaries } from './PoliciesPanel';

/** Bancassurance sur un crédit accordé : l'assurance emprunteur existante ou sa souscription. */
export function LoanInsurance({ loan }: { loan: LoanApplication }) {
  const seller = hasRole(loadSession(), 'charge-clientele', 'jatigi-admin');
  const intermediaries = useIntermediaries();
  const [policy, setPolicy] = useState<Policy | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [premium, setPremium] = useState('');
  const [frequency, setFrequency] = useState('MONTHLY');
  const [intermediaryId, setIntermediaryId] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Policy[]>(`/policies?filter=all&customerId=${loan.customer_id}`).then(
      (l) => setPolicy(l.find((p) => p.loan_application_id === loan.id && p.status === 'ACTIVE') ?? null),
      () => setPolicy(null),
    );
  }, [loan.id, loan.customer_id]);
  useEffect(() => {
    const bank = intermediaries.find((i) => i.kind === 'BANK');
    if (bank && !intermediaryId) setIntermediaryId(bank.id);
  }, [intermediaries, intermediaryId]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      setPolicy(await api<Policy>(`/loan-applications/${loan.id}/insurance`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ premiumAmount: Number(premium.replace(/\s/g, '').replace(',', '.')), premiumFrequency: frequency, intermediaryId: intermediaryId || null }),
      }));
      setOpen(false);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (!['APPROVED', 'SENT_TO_SIB'].includes(loan.status) || policy === undefined) return null;
  return (
    <section className="panel" aria-labelledby="assurance-emprunteur">
      <h2 id="assurance-emprunteur">Assurance emprunteur</h2>
      {policy ? (
        <p>
          Couvert par la <Link to={`/assurance/polices/${policy.id}`}>police n°{' '}{policy.policy_number}</Link> jusqu’au {day(policy.end_date)},
          {' '}{money(policy.premium_amount)} {FREQUENCY[policy.premium_frequency]}.
        </p>
      ) : !open ? (
        <>
          <p className="muted">Ce crédit n’est pas couvert. Le capital de {money(loan.amount, loan.currency)} serait assuré sur {loan.duration_months} mois.</p>
          {seller && <button type="button" className="primary" onClick={() => setOpen(true)}>Souscrire l’assurance emprunteur</button>}
        </>
      ) : (
        <form className="form inset" onSubmit={submit}>
          <div className="two">
            <label>Prime en FCFA<input required inputMode="decimal" value={premium} onChange={(e) => setPremium(e.target.value)} /></label>
            <label>Périodicité<select value={frequency} onChange={(e) => setFrequency(e.target.value)}>{Object.entries(FREQUENCY).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label>Distribuée par<select value={intermediaryId} onChange={(e) => setIntermediaryId(e.target.value)}><option value="">Vente directe</option>{intermediaries.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label>
          </div>
          {error && <p className="notice notice-bad">{error}</p>}
          <div className="actions"><button type="submit" className="primary">Souscrire l’assurance emprunteur</button><button type="button" className="link-button" onClick={() => setOpen(false)}>Annuler</button></div>
        </form>
      )}
    </section>
  );
}
