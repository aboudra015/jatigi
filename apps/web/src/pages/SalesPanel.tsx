import { FormEvent, useEffect, useState } from 'react';
import { api, Customer, Interaction, Opportunity } from '../api';
import { day, INTERACTION, money, moment, PRODUCT, STAGE } from '../format';
import { hasRole, loadSession } from '../session';

const json = (method: string, body: object): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** Suivi commercial de la fiche client : chargé, contacts et opportunités. */
export function SalesPanel({ customer, onChanged }: { customer: Customer; onChanged: () => void }) {
  const session = loadSession();
  const canSell = hasRole(session, 'charge-clientele', 'jatigi-admin');
  const isAdmin = hasRole(session, 'jatigi-admin');
  const [interactions, setInteractions] = useState<Interaction[]>([]);
  const [opps, setOpps] = useState<Opportunity[]>([]);
  const [form, setForm] = useState<'contact' | 'opp' | 'assign' | null>(null);
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion((v) => v + 1);

  useEffect(() => {
    api<Interaction[]>(`/customers/${customer.id}/interactions`).then(setInteractions, () => setInteractions([]));
    api<Opportunity[]>(`/opportunities?all=1&customerId=${customer.id}`).then(setOpps, () => setOpps([]));
  }, [customer.id, version]);

  return (
    <section aria-labelledby="suivi-co" className="panel">
      <div className="panel-head">
        <h2 id="suivi-co">Suivi commercial</h2>
        {canSell && !form && (
          <div className="actions">
            <button type="button" className="secondary" onClick={() => setForm('contact')}>Noter un contact</button>
            <button type="button" className="secondary" onClick={() => setForm('opp')}>Nouvelle opportunité</button>
          </div>
        )}
      </div>

      <p>
        Chargé de clientèle : <strong>{customer.assigned_to ?? 'non affecté'}</strong>
        {isAdmin && !form && (
          <>
            {' '}
            <button type="button" className="link-button" onClick={() => setForm('assign')}>Changer</button>
          </>
        )}
      </p>

      {form === 'assign' && (
        <AssignForm customer={customer} onDone={() => { setForm(null); onChanged(); }} onCancel={() => setForm(null)} />
      )}
      {form === 'contact' && (
        <ContactForm customerId={customer.id} onDone={() => { setForm(null); refresh(); }} onCancel={() => setForm(null)} />
      )}
      {form === 'opp' && (
        <OpportunityForm customerId={customer.id} onDone={() => { setForm(null); refresh(); }} onCancel={() => setForm(null)} />
      )}

      <div className="columns even tight">
        <div>
          <h3>Opportunités</h3>
          {opps.length === 0 ? (
            <p className="muted">Aucune opportunité.</p>
          ) : (
            <ul className="plain-list">
              {opps.map((o) => (
                <li key={o.id}>
                  <strong>{o.title}</strong> <span className={`tag tag-${o.stage === 'WON' ? 'good' : o.stage === 'LOST' ? 'muted' : 'wait'}`}>{STAGE[o.stage]}</span>
                  <span className="sub">
                    {PRODUCT[o.product]}
                    {o.amount ? `, ${money(o.amount, o.currency)}` : ''}
                    {o.expected_close_on && !o.closed_at ? `, signature visée le ${day(o.expected_close_on)}` : ''}
                    {o.lost_reason ? `, perdue : ${o.lost_reason}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h3>Contacts</h3>
          {interactions.length === 0 ? (
            <p className="muted">Aucun contact noté.</p>
          ) : (
            <ol className="timeline">
              {interactions.map((i) => (
                <li key={i.id}>
                  <p className="timeline-head">{INTERACTION[i.kind]}</p>
                  <p>{i.summary}</p>
                  {i.next_action && (
                    <p className={i.next_action_done_at ? 'done' : undefined}>
                      À faire le {day(i.next_action_on)} : {i.next_action}
                      {i.next_action_done_at ? ' (fait)' : ''}
                    </p>
                  )}
                  <p className="sub">{i.created_by}, {moment(i.occurred_at)}</p>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </section>
  );
}

function useSubmit(run: () => Promise<unknown>, onDone: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await run();
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  return { submit, error, busy };
}

function ContactForm({ customerId, onDone, onCancel }: { customerId: string; onDone: () => void; onCancel: () => void }) {
  const [kind, setKind] = useState<Interaction['kind']>('CALL');
  const [summary, setSummary] = useState('');
  const [nextAction, setNextAction] = useState('');
  const [nextActionOn, setNextActionOn] = useState('');
  const { submit, error, busy } = useSubmit(
    () => api(`/customers/${customerId}/interactions`, json('POST', {
      kind, summary, nextAction: nextAction || null, nextActionOn: nextAction ? nextActionOn : null,
    })),
    onDone,
  );
  return (
    <form className="form inset" onSubmit={submit}>
      <label>
        Type de contact
        <select value={kind} onChange={(e) => setKind(e.target.value as Interaction['kind'])}>
          {Object.entries(INTERACTION).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>
      <label>
        Ce qui a été dit
        <textarea required rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} />
      </label>
      <div className="two">
        <label>
          Prochaine action (facultatif)
          <input value={nextAction} onChange={(e) => setNextAction(e.target.value)} placeholder="Ex. envoyer la simulation" />
        </label>
        <label>
          À faire le
          <input type="date" value={nextActionOn} onChange={(e) => setNextActionOn(e.target.value)} required={!!nextAction} />
        </label>
      </div>
      {error && <p className="notice notice-bad">{error}</p>}
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>Enregistrer le contact</button>
        <button type="button" className="link-button" onClick={onCancel}>Annuler</button>
      </div>
    </form>
  );
}

function OpportunityForm({ customerId, onDone, onCancel }: { customerId: string; onDone: () => void; onCancel: () => void }) {
  const [product, setProduct] = useState<Opportunity['product']>('LOAN');
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [expectedCloseOn, setDate] = useState('');
  const { submit, error, busy } = useSubmit(
    () => api('/opportunities', json('POST', {
      customerId, product, title, amount: amount ? Number(amount.replace(/\s/g, '').replace(',', '.')) : null, expectedCloseOn: expectedCloseOn || null,
    })),
    onDone,
  );
  return (
    <form className="form inset" onSubmit={submit}>
      <div className="two">
        <label>
          Produit
          <select value={product} onChange={(e) => setProduct(e.target.value as Opportunity['product'])}>
            {Object.entries(PRODUCT).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label>
          Intitulé
          <input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Ex. crédit d’équipement" />
        </label>
        <label>
          Montant envisagé en FCFA (facultatif)
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label>
          Signature visée le (facultatif)
          <input type="date" value={expectedCloseOn} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>
      {error && <p className="notice notice-bad">{error}</p>}
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>Créer l’opportunité</button>
        <button type="button" className="link-button" onClick={onCancel}>Annuler</button>
      </div>
    </form>
  );
}

function AssignForm({ customer, onDone, onCancel }: { customer: Customer; onDone: () => void; onCancel: () => void }) {
  const [assignee, setAssignee] = useState(customer.assigned_to ?? '');
  const { submit, error, busy } = useSubmit(() => api(`/customers/${customer.id}/assignee`, json('PUT', { assignee: assignee || null })), onDone);
  return (
    <form className="form inset" onSubmit={submit}>
      <label>
        Identifiant du chargé de clientèle (vide pour retirer l’affectation)
        <input value={assignee} onChange={(e) => setAssignee(e.target.value)} />
      </label>
      {error && <p className="notice notice-bad">{error}</p>}
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>Affecter le client</button>
        <button type="button" className="link-button" onClick={onCancel}>Annuler</button>
      </div>
    </form>
  );
}
