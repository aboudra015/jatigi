import { FormEvent, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, Intermediary, Policy } from '../api';
import { FREQUENCY, POLICY_PRODUCT } from '../format';
import { hasRole, loadSession } from '../session';
import { PolicyRows } from './Insurance';

const num = (v: string) => (v ? Number(v.replace(/\s/g, '').replace(',', '.')) : null);

/** Bloc « Assurance » de la fiche client : polices détenues et souscription. */
export function PoliciesPanel({ customerId }: { customerId: string }) {
  const canSell = hasRole(loadSession(), 'charge-clientele', 'jatigi-admin');
  const [rows, setRows] = useState<Policy[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    api<Policy[]>(`/policies?filter=all&customerId=${customerId}`).then(setRows, () => setRows([]));
  }, [customerId]);
  return (
    <section className="panel" aria-labelledby="assurance-client">
      <div className="panel-head">
        <h2 id="assurance-client">Assurance</h2>
        {canSell && !open && <button type="button" className="secondary" onClick={() => setOpen(true)}>Souscrire une police</button>}
      </div>
      {open && <PolicyForm customerId={customerId} onCancel={() => setOpen(false)} />}
      {rows.length === 0 && !open && <p className="muted">Aucune police d’assurance.</p>}
      {rows.length > 0 && <PolicyRows rows={rows} showCustomer={false} />}
    </section>
  );
}

export function useIntermediaries() {
  const [list, setList] = useState<Intermediary[]>([]);
  useEffect(() => { api<Intermediary[]>('/intermediaries').then((l) => setList(l.filter((i) => i.active)), () => setList([])); }, []);
  return list;
}

function PolicyForm({ customerId, onCancel }: { customerId: string; onCancel: () => void }) {
  const navigate = useNavigate();
  const intermediaries = useIntermediaries();
  const today = new Date().toISOString().slice(0, 10);
  const nextYear = new Date(Date.now() + 364 * 864e5).toISOString().slice(0, 10);
  const [f, setF] = useState({ product: 'AUTO', intermediaryId: '', startDate: today, endDate: nextYear, premiumAmount: '', premiumFrequency: 'ANNUAL', insuredAmount: '', policyNumber: '' });
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      const p = await api<Policy>('/policies', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...f, customerId, intermediaryId: f.intermediaryId || null, policyNumber: f.policyNumber || null, premiumAmount: num(f.premiumAmount), insuredAmount: num(f.insuredAmount) }),
      });
      navigate(`/assurance/polices/${p.id}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <form className="form inset" onSubmit={submit}>
      <div className="two">
        <label>Produit<select value={f.product} onChange={set('product')}>{Object.entries(POLICY_PRODUCT).filter(([v]) => v !== 'LOAN_INSURANCE').map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>Distribuée par<select value={f.intermediaryId} onChange={set('intermediaryId')}><option value="">Vente directe</option>{intermediaries.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label>
        <label>Date d’effet<input type="date" required value={f.startDate} onChange={set('startDate')} /></label>
        <label>Échéance<input type="date" required min={f.startDate} value={f.endDate} onChange={set('endDate')} /></label>
        <label>Prime en FCFA<input required inputMode="decimal" value={f.premiumAmount} onChange={set('premiumAmount')} /></label>
        <label>Périodicité<select value={f.premiumFrequency} onChange={set('premiumFrequency')}>{Object.entries(FREQUENCY).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>Capital assuré en FCFA (facultatif)<input inputMode="decimal" value={f.insuredAmount} onChange={set('insuredAmount')} /></label>
        <label>N° de police existant (facultatif)<input value={f.policyNumber} onChange={set('policyNumber')} /></label>
      </div>
      {error && <p className="notice notice-bad">{error}</p>}
      <div className="actions"><button type="submit" className="primary">Souscrire la police</button><button type="button" className="link-button" onClick={onCancel}>Annuler</button></div>
    </form>
  );
}
