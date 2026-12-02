import { FormEvent, useState } from 'react';
import { api, Complaint } from '../api';
import { CATEGORY, CHANNEL } from '../format';

/** Saisie d'une réclamation depuis la fiche client. */
export function ComplaintForm({ customerId, onCreated, onCancel }: { customerId: string; onCreated: (c: Complaint) => void; onCancel: () => void }) {
  const [channel, setChannel] = useState('AGENCY');
  const [category, setCategory] = useState('FEES');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const created = await api<Complaint>('/complaints', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerId, channel, category, subject, description }),
      });
      onCreated(created);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form className="form inset" onSubmit={submit}>
      <div className="two">
        <label>
          Reçue par
          <select value={channel} onChange={(e) => setChannel(e.target.value)}>
            {Object.entries(CHANNEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label>
          Catégorie
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            {Object.entries(CATEGORY).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
      </div>
      <label>
        Objet
        <input required maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Ex. frais prélevés deux fois" />
      </label>
      <label>
        Ce que dit le client
        <textarea required rows={4} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      {error && <p className="notice notice-bad">{error}</p>}
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>
          {busy ? 'Enregistrement…' : 'Enregistrer la réclamation'}
        </button>
        <button type="button" className="link-button" onClick={onCancel}>Annuler</button>
      </div>
    </form>
  );
}
