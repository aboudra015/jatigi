import { FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, LoanApplication } from '../api';
import { day, LOAN_PRODUCT, LOAN_STATUS, money } from '../format';
import { hasRole, loadSession } from '../session';

/** Bloc « Crédits » de la fiche client : demandes existantes et saisie d'une nouvelle demande. */
export function LoansPanel({ customerId }: { customerId: string }) {
  const canCreate = hasRole(loadSession(), 'charge-clientele', 'jatigi-admin');
  const [loans, setLoans] = useState<LoanApplication[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    api<LoanApplication[]>(`/loan-applications?filter=all&customerId=${customerId}`).then(setLoans, () => setLoans([]));
  }, [customerId]);

  return (
    <section className="panel" aria-labelledby="credits-client">
      <div className="panel-head">
        <h2 id="credits-client">Crédits</h2>
        {canCreate && !open && <button type="button" className="secondary" onClick={() => setOpen(true)}>Nouvelle demande de crédit</button>}
      </div>
      {open && <LoanForm customerId={customerId} onCancel={() => setOpen(false)} />}
      {loans.length === 0 && !open && <p className="muted">Aucune demande de crédit.</p>}
      {loans.length > 0 && (
        <ul className="plain-list">
          {loans.map((l) => (
            <li key={l.id}>
              <Link to={`/credits/${l.id}`}>{LOAN_PRODUCT[l.product]}, {money(l.amount, l.currency)}</Link>{' '}
              <span className={`tag tag-${LOAN_STATUS[l.status].tone}`}>{LOAN_STATUS[l.status].label}</span>
              <span className="sub">{l.reference}, créée le {day(l.created_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const num = (v: string) => (v.trim() ? Number(v.replace(/\s/g, '').replace(',', '.')) : null);

function LoanForm({ customerId, onCancel }: { customerId: string; onCancel: () => void }) {
  const navigate = useNavigate();
  const [product, setProduct] = useState<LoanApplication['product']>('CONSUMER');
  const [amount, setAmount] = useState('');
  const [duration, setDuration] = useState('12');
  const [rate, setRate] = useState('');
  const [purpose, setPurpose] = useState('');
  const [income, setIncome] = useState('');
  const [debt, setDebt] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const created = await api<LoanApplication>('/loan-applications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId, product, amount: num(amount), durationMonths: num(duration), annualRatePct: num(rate),
          purpose, monthlyIncome: num(income), existingMonthlyDebt: num(debt) ?? 0,
        }),
      });
      navigate(`/credits/${created.id}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form className="form inset" onSubmit={submit}>
      <div className="two">
        <label>
          Produit
          <select value={product} onChange={(e) => setProduct(e.target.value as LoanApplication['product'])}>
            {Object.entries(LOAN_PRODUCT).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label>
          Montant demandé en FCFA
          <input required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label>
          Durée en mois
          <input required inputMode="numeric" value={duration} onChange={(e) => setDuration(e.target.value)} />
        </label>
        <label>
          Taux annuel indicatif en % (facultatif)
          <input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
        </label>
        <label>
          Revenu mensuel en FCFA (facultatif)
          <input inputMode="decimal" value={income} onChange={(e) => setIncome(e.target.value)} />
        </label>
        <label>
          Charges de crédit actuelles par mois
          <input inputMode="decimal" value={debt} onChange={(e) => setDebt(e.target.value)} placeholder="0" />
        </label>
      </div>
      <label>
        Objet du crédit
        <textarea required rows={2} value={purpose} onChange={(e) => setPurpose(e.target.value)} />
      </label>
      {error && <p className="notice notice-bad">{error}</p>}
      <div className="actions">
        <button type="submit" className="primary">Créer la demande</button>
        <button type="button" className="link-button" onClick={onCancel}>Annuler</button>
      </div>
    </form>
  );
}
