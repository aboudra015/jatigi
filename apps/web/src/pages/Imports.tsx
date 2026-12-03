import { FormEvent, useCallback, useEffect, useState } from 'react';
import { api, Connector, ImportRun } from '../api';
import { DATASET, IMPORT_STATUS, moment } from '../format';
import { hasRole, loadSession } from '../session';

export function Imports() {
  const canUpload = hasRole(loadSession(), 'jatigi-admin');
  const [history, setHistory] = useState<ImportRun[] | null>(null);
  const [selected, setSelected] = useState<ImportRun | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api<ImportRun[]>('/imports').then(setHistory, (e: Error) => setError(e.message));
  }, []);
  useEffect(refresh, [refresh]);

  async function open(id: string) {
    try {
      setSelected(await api<ImportRun>(`/imports/${id}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <>
      <header className="page-head">
        <h1>Imports SIB</h1>
        <p className="muted">Les arrêtés de fin de journée alimentent les fiches clients et les comptes.</p>
      </header>

      {canUpload && (
        <UploadForm
          onDone={(run) => {
            setSelected(run);
            refresh();
          }}
        />
      )}

      {error && <p className="notice notice-bad">{error}</p>}
      {selected && <RunReport run={selected} />}

      <section aria-labelledby="hist">
        <h2 id="hist">Historique</h2>
        {history?.length === 0 && <p className="muted">Aucun import pour l’instant.</p>}
        {history && history.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Fichier</th>
                  <th scope="col">Données</th>
                  <th scope="col">Statut</th>
                  <th scope="col" className="num">Lignes importées</th>
                </tr>
              </thead>
              <tbody>
                {history.map((r) => (
                  <tr key={r.id} aria-current={selected?.id === r.id ? 'true' : undefined}>
                    <td className="nowrap">{moment(r.created_at)}</td>
                    <td>
                      <button type="button" className="row-link link-button" onClick={() => open(r.id)}>
                        {r.file_name}
                      </button>
                      <span className="sub">par {r.requested_by}</span>
                    </td>
                    <td>{DATASET[r.dataset]}</td>
                    <td>
                      <span className={`tag tag-${IMPORT_STATUS[r.status].tone}`}>{IMPORT_STATUS[r.status].label}</span>
                    </td>
                    <td className="num">
                      {r.rows_ok} / {r.rows_total}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function UploadForm({ onDone }: { onDone: (run: ImportRun) => void }) {
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [connector, setConnector] = useState('');
  const [dataset, setDataset] = useState<'customers' | 'accounts' | 'arrears'>('customers');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'bad' | 'info'; text: string } | null>(null);

  useEffect(() => {
    api<Connector[]>('/imports/connectors').then((list) => {
      setConnectors(list);
      setConnector(list.find((c) => c.id.startsWith('amplitude'))?.id ?? list[0]?.id ?? '');
    });
  }, []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    if (!file) return;
    setBusy(true);
    setMessage(null);
    const body = new FormData();
    body.append('file', file);
    try {
      const res = await api<{ duplicate: boolean; run: ImportRun }>(`/imports/${connector}/${dataset}`, { method: 'POST', body });
      if (res.duplicate) setMessage({ tone: 'info', text: 'Ce fichier a déjà été importé : voici le résultat de son premier import.' });
      onDone(res.run);
      form.reset();
      setFile(null);
    } catch (err) {
      setMessage({ tone: 'bad', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="upload" onSubmit={submit}>
      <h2>Importer un arrêté</h2>
      <div className="upload-grid">
        <label>
          Format du SIB
          <select value={connector} onChange={(e) => setConnector(e.target.value)}>
            {connectors.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <fieldset>
          <legend>Contenu du fichier</legend>
          <label className="inline">
            <input type="radio" name="dataset" checked={dataset === 'customers'} onChange={() => setDataset('customers')} />
            Clients
          </label>
          <label className="inline">
            <input type="radio" name="dataset" checked={dataset === 'accounts'} onChange={() => setDataset('accounts')} />
            Comptes
          </label>
          <label className="inline">
            <input type="radio" name="dataset" checked={dataset === 'arrears'} onChange={() => setDataset('arrears')} />
            Impayés
          </label>
        </fieldset>
        <label>
          Fichier
          <input type="file" accept=".csv,.txt,.dat,.unl" required onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
      </div>
      <p className="muted small">Importez dans l’ordre clients, comptes, puis impayés. Le fichier des impayés doit être la liste complète du jour : un impayé absent est considéré comme régularisé.</p>
      {message && <p className={`notice ${message.tone === 'bad' ? 'notice-bad' : ''}`}>{message.text}</p>}
      <button type="submit" className="primary" disabled={busy || !file}>
        {busy ? 'Import en cours…' : 'Importer le fichier'}
      </button>
    </form>
  );
}

function RunReport({ run }: { run: ImportRun }) {
  const status = IMPORT_STATUS[run.status];
  return (
    <section className="report" aria-live="polite" aria-labelledby="report-title">
      <h2 id="report-title">
        {run.file_name} <span className={`tag tag-${status.tone}`}>{status.label}</span>
      </h2>
      <p>
        {run.rows_ok} ligne{run.rows_ok > 1 ? 's' : ''} importée{run.rows_ok > 1 ? 's' : ''} sur {run.rows_total}
        {run.rows_error > 0 && `, ${run.rows_error} à corriger dans le SIB puis à réimporter`}.
      </p>
      {run.errors && run.errors.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col" className="num">Ligne</th>
                <th scope="col">Problème</th>
              </tr>
            </thead>
            <tbody>
              {run.errors.map((e, i) => (
                <tr key={i}>
                  <td className="num">{e.line || '—'}</td>
                  <td>{e.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
