import { FormEvent, useEffect, useState } from 'react';
import { api, Campaign } from '../api';
import { CAMPAIGN_CHANNEL, moment } from '../format';
import { hasRole, loadSession } from '../session';

const LIMIT = { SMS: 459, WHATSAPP: 1000, EMAIL: 5000 } as const;
const codes = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);

/** Campagnes : ciblage des clients consentants, lancement, export vers le prestataire d'envoi. */
export function Campaigns() {
  const isAdmin = hasRole(loadSession(), 'jatigi-admin');
  const [list, setList] = useState<Campaign[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = () => api<Campaign[]>('/campaigns').then(setList, (e: Error) => setError(e.message));
  useEffect(() => { load(); }, []);

  async function launch(id: string) {
    setError(null);
    try {
      await api(`/campaigns/${id}/launch`, { method: 'POST' });
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function download(c: Campaign) {
    const s = loadSession();
    const headers: Record<string, string> = {};
    if (s?.kind === 'keycloak' && s.accessToken) headers.Authorization = `Bearer ${s.accessToken}`;
    if (s?.kind === 'dev') {
      Object.assign(headers, { 'x-dev-user': s.username, 'x-dev-institution': s.institution, 'x-dev-roles': s.roles.join(',') });
      if (s.devToken) headers['x-dev-token'] = s.devToken;
    }
    const res = await fetch(`/api/v1/campaigns/${c.id}/recipients.csv`, { headers });
    if (!res.ok) return setError((await res.json().catch(() => null))?.message ?? `Erreur ${res.status}`);
    const url = URL.createObjectURL(await res.blob());
    Object.assign(document.createElement('a'), { href: url, download: `campagne_${c.name.replace(/[^\p{L}\p{N}]+/gu, '_')}.csv` }).click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <header className="page-head">
        <h1>Campagnes</h1>
        {isAdmin && !creating && <button type="button" className="primary" onClick={() => setCreating(true)}>Nouvelle campagne</button>}
      </header>
      <p className="muted">Seuls les clients qui ont donné leur consentement aux messages commerciaux sont ciblés. Le consentement se recueille sur la fiche client.</p>
      {error && <p className="notice notice-bad">{error}</p>}
      {creating && <CampaignForm onCancel={() => setCreating(false)} onCreated={() => { setCreating(false); load(); }} />}
      {list?.length === 0 && !creating && <div className="empty"><p>Aucune campagne pour l’instant.</p></div>}
      {list && list.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th scope="col">Campagne</th><th scope="col">Canal</th><th scope="col">Statut</th><th scope="col" className="num">Destinataires</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr>
            </thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.id}>
                  <td><strong>{c.name}</strong><span className="sub">créée par {c.created_by}, {moment(c.created_at)}</span></td>
                  <td>{CAMPAIGN_CHANNEL[c.channel]}</td>
                  <td><span className={`tag tag-${c.status === 'READY' ? 'good' : 'wait'}`}>{c.status === 'READY' ? 'Lancée' : 'Brouillon'}</span></td>
                  <td className="num">{c.recipients_count ?? '—'}</td>
                  <td className="nowrap">
                    {isAdmin && c.status === 'DRAFT' && <button type="button" className="secondary" onClick={() => launch(c.id)}>Lancer</button>}
                    {isAdmin && c.status === 'READY' && <button type="button" className="secondary" onClick={() => download(c)}>Fichier pour l’envoi</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function CampaignForm({ onCancel, onCreated }: { onCancel: () => void; onCreated: () => void }) {
  const [name, setName] = useState('');
  const [channel, setChannel] = useState<keyof typeof LIMIT>('SMS');
  const [message, setMessage] = useState('Bonjour {prenom}, ');
  const [segments, setSegments] = useState('');
  const [branches, setBranches] = useState('');
  const [products, setProducts] = useState('');
  const [kind, setKind] = useState('');
  const [preview, setPreview] = useState<{ reached: number; excludedNoConsent: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const filters = () => ({ segments: codes(segments), branches: codes(branches), productCodes: codes(products), kind: kind || null });
  const json = (body: object): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // L'estimation se recalcule dès que le ciblage change.
  useEffect(() => {
    const t = setTimeout(() => {
      api<{ reached: number; excludedNoConsent: number }>('/campaigns/preview', json({ channel, filters: filters() })).then(setPreview, () => setPreview(null));
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel, segments, branches, products, kind]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api('/campaigns', json({ name, channel, message, filters: filters() }));
      onCreated();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form className="panel form" onSubmit={submit}>
      <h2>Nouvelle campagne</h2>
      <div className="two">
        <label>Nom de la campagne<input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex. épargne Tabaski" /></label>
        <label>
          Canal
          <select value={channel} onChange={(e) => setChannel(e.target.value as keyof typeof LIMIT)}>
            {Object.entries(CAMPAIGN_CHANNEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label>Segments (codes séparés par des virgules)<input value={segments} onChange={(e) => setSegments(e.target.value)} placeholder="PART, PREM" /></label>
        <label>Agences<input value={branches} onChange={(e) => setBranches(e.target.value)} placeholder="AG01, AG02" /></label>
        <label>Détenteurs du produit<input value={products} onChange={(e) => setProducts(e.target.value)} placeholder="CPTCOUR" /></label>
        <label>
          Type de client
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Tous</option>
            <option value="PERSON">Particuliers</option>
            <option value="COMPANY">Personnes morales</option>
          </select>
        </label>
      </div>
      <label>
        Message ({message.length} / {LIMIT[channel]} caractères ; {'{prenom}'} et {'{nom}'} sont remplacés)
        <textarea required rows={3} maxLength={LIMIT[channel]} value={message} onChange={(e) => setMessage(e.target.value)} />
      </label>
      {preview && (
        <p className="deadline">
          {preview.reached} client{preview.reached > 1 ? 's' : ''} recevr{preview.reached > 1 ? 'ont' : 'a'} ce message
          {preview.excludedNoConsent > 0 && `, ${preview.excludedNoConsent} exclu${preview.excludedNoConsent > 1 ? 's' : ''} faute de consentement`}.
        </p>
      )}
      {error && <p className="notice notice-bad">{error}</p>}
      <div className="actions">
        <button type="submit" className="primary">Créer la campagne</button>
        <button type="button" className="link-button" onClick={onCancel}>Annuler</button>
      </div>
    </form>
  );
}
