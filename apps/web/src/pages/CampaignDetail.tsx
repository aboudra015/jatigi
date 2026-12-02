import { Fragment, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError, Campaign, MessagingInfo, RecipientStatus } from '../api';
import { CAMPAIGN_CHANNEL, campaignState, moment } from '../format';
import { hasRole, loadSession } from '../session';
import { downloadRecipients } from './Campaigns';

/** Étapes de remise, dans l'ordre où elles s'affichent sur la barre de suivi. */
const STEPS: { key: RecipientStatus[]; label: string; cls: string }[] = [
  { key: ['DELIVERED'], label: 'Remis', cls: 'seg-delivered' },
  { key: ['SENT'], label: 'Envoyés, sans accusé', cls: 'seg-sent' },
  { key: ['QUEUED', 'SENDING', 'PENDING'], label: 'En attente', cls: 'seg-queued' },
  { key: ['FAILED'], label: 'Échecs', cls: 'seg-failed' },
  { key: ['SKIPPED'], label: 'Non envoyés', cls: 'seg-skipped' },
];

export function CampaignDetail() {
  const { id } = useParams();
  const isAdmin = hasRole(loadSession(), 'jatigi-admin');
  const [c, setC] = useState<Campaign | null>(null);
  const [gw, setGw] = useState<MessagingInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const load = () => api<Campaign>(`/campaigns/${id}`).then(setC, (e: ApiError) => setError(e.status === 404 ? 'Cette campagne n’existe pas.' : e.message));
  useEffect(() => { load(); api<MessagingInfo>('/messaging').then(setGw, () => setGw(null)); }, [id]);
  // Suivi en direct tant que l'envoi tourne, puis dix minutes pour recueillir les accusés de réception.
  const awaitingReceipts = !!c?.counts?.SENT && !!c.send_finished_at && Date.now() - Date.parse(c.send_finished_at) < 10 * 60_000;
  const live = c?.send_status === 'SENDING' || awaitingReceipts;
  useEffect(() => {
    if (!live) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [live]);

  async function act(path: string) {
    setError(null);
    setConfirming(false);
    try {
      await api(`/campaigns/${id}/${path}`, { method: 'POST' });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!c) return error ? <p className="notice notice-bad">{error}</p> : <p className="muted">Chargement…</p>;
  const state = campaignState(c);
  const total = c.recipients_count ?? 0;
  const counts = c.counts ?? {};
  const n = (keys: RecipientStatus[]) => keys.reduce((s, k) => s + (counts[k] ?? 0), 0);
  const canGateway = gw && c.channel !== 'EMAIL' && gw.channels.includes(c.channel);

  return (
    <>
      <Link to="/campagnes" className="back">Retour aux campagnes</Link>
      <header className="client-head">
        <div>
          <h1>{c.name}</h1>
          <p className="muted">{CAMPAIGN_CHANNEL[c.channel]}, créée par {c.created_by} le {moment(c.created_at)}</p>
        </div>
        <span className={`tag tag-${state.tone}`}>{state.label}</span>
      </header>
      {error && <p className="notice notice-bad">{error}</p>}

      <div className="columns">
        <section aria-labelledby="message">
          <h2 id="message">Message</h2>
          <p className="quote">{c.message}</p>
          {c.channel !== 'EMAIL' && !/\bstop\b|arr[eê]t/i.test(c.message ?? '') && (
            <p className="small muted">Le message n’indique pas comment se désinscrire (par exemple « STOP au … »).</p>
          )}
        </section>

        <section aria-labelledby="envoi">
          <h2 id="envoi">Envoi</h2>
          {c.status === 'DRAFT' && (
            <>
              <p>Préparer l’envoi fige la liste des clients consentants et leurs messages personnalisés.</p>
              {isAdmin && <button type="button" className="primary" onClick={() => act('launch')}>Préparer l’envoi</button>}
            </>
          )}

          {c.status === 'READY' && (
            <>
              <p><strong>{total.toLocaleString('fr-FR')}</strong> destinataire{total > 1 ? 's' : ''} figé{total > 1 ? 's' : ''} le {c.launched_at ? moment(c.launched_at) : '—'}.</p>

              {!c.send_status && gw && (
                canGateway ? (
                  <div className="send-box">
                    <p>
                      Passerelle : <strong>{gw.label}</strong>, {gw.ratePerSecond} message{gw.ratePerSecond > 1 ? 's' : ''} par seconde.
                      {gw.quietHours && ` Aucun envoi entre ${gw.quietHours[0]} h et ${gw.quietHours[1]} h.`}
                    </p>
                    {gw.simulated && <p className="notice">Mode simulation : aucun message ne partira réellement.</p>}
                    {gw.quietNow && <p className="notice">Plage sans envoi en cours : les messages partiront à {gw.quietHours?.[1]} h.</p>}
                    {isAdmin && !confirming && <button type="button" className="primary" onClick={() => setConfirming(true)}>Envoyer la campagne</button>}
                    {isAdmin && confirming && (
                      <div className="actions wrap">
                        <button type="button" className="primary" onClick={() => act('send')}>Confirmer l’envoi à {total.toLocaleString('fr-FR')} client{total > 1 ? 's' : ''}</button>
                        <button type="button" className="link-button" onClick={() => setConfirming(false)}>Annuler</button>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="muted">La passerelle {gw.label} n’envoie pas les {CAMPAIGN_CHANNEL[c.channel]} : utilisez le fichier pour votre prestataire.</p>
                )
              )}

              {c.send_status && (
                <>
                  <div className="progress" role="img" aria-label={STEPS.map((s) => `${s.label} : ${n(s.key)}`).join(', ')}>
                    {STEPS.map((s) => n(s.key) > 0 && <span key={s.label} className={s.cls} style={{ width: `${(n(s.key) / Math.max(total, 1)) * 100}%` }} />)}
                  </div>
                  <dl className="facts progress-legend">
                    {STEPS.map((s) => (<Fragment key={s.label}><dt><span className={`dot ${s.cls}`} />{s.label}</dt><dd>{n(s.key).toLocaleString('fr-FR')}</dd></Fragment>))}
                  </dl>
                  <p className="small muted">
                    Envoi lancé par {c.send_started_by} le {c.send_started_at ? moment(c.send_started_at) : '—'}
                    {c.send_finished_at ? `, terminé le ${moment(c.send_finished_at)}` : ''}.
                  </p>
                  {isAdmin && c.send_status === 'SENDING' && <button type="button" className="secondary" onClick={() => act('cancel-sending')}>Arrêter l’envoi</button>}
                </>
              )}

              {isAdmin && !c.send_status && (
                <p className="small">
                  Autre prestataire : <button type="button" className="link-button" onClick={() => downloadRecipients(c).catch((e: Error) => setError(e.message))}>télécharger le fichier des destinataires</button>.
                </p>
              )}
            </>
          )}
        </section>
      </div>

      {c.failures && c.failures.length > 0 && (
        <section aria-labelledby="echecs">
          <h2 id="echecs">Non remis</h2>
          <div className="table-wrap">
            <table>
              <thead><tr><th scope="col">Client</th><th scope="col">Numéro</th><th scope="col">Motif</th></tr></thead>
              <tbody>
                {c.failures.map((f) => (
                  <tr key={f.customer_id}>
                    <td><Link to={`/clients/${f.customer_id}`}>{f.customer_name}</Link></td>
                    <td className="nowrap">{f.address}</td>
                    <td>{f.error ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
