import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, Customer, Page } from '../api';
import { customerName, KYC, phone } from '../format';
import { hasRole, loadSession } from '../session';

const PAGE_SIZE = 20;

export function Customers() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const page = Math.max(1, Number(params.get('page') ?? 1));
  const [input, setInput] = useState(q);
  const [data, setData] = useState<Page<Customer> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canImport = hasRole(loadSession(), 'jatigi-admin');

  // La recherche part 300 ms après la dernière frappe.
  useEffect(() => {
    const t = setTimeout(() => {
      if (input !== q) setParams(input ? { q: input } : {}, { replace: true });
    }, 300);
    return () => clearTimeout(t);
  }, [input, q, setParams]);

  useEffect(() => {
    let live = true;
    setError(null);
    api<Page<Customer>>(`/customers?q=${encodeURIComponent(q)}&page=${page}&pageSize=${PAGE_SIZE}`)
      .then((d) => live && setData(d))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [q, page]);

  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  const goTo = (p: number) => setParams({ ...(q ? { q } : {}), page: String(p) });

  return (
    <>
      <header className="page-head">
        <h1>Clients</h1>
        {data && <p className="muted">{data.total.toLocaleString('fr-FR')} client{data.total > 1 ? 's' : ''}</p>}
      </header>

      <label className="search">
        <span className="visually-hidden">Rechercher un client</span>
        <input
          type="search"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Nom, raison sociale, téléphone ou numéro client"
          autoFocus
        />
      </label>

      {error && <p className="notice notice-bad">{error}</p>}

      {data && data.items.length === 0 && (
        <div className="empty">
          {q ? (
            <p>Aucun client ne correspond à « {q} ». Vérifiez l’orthographe, ou cherchez par numéro de téléphone.</p>
          ) : (
            <p>
              Aucun client pour l’instant.{' '}
              {canImport ? <Link to="/imports">Importez un arrêté clients depuis le SIB.</Link> : 'Les clients apparaîtront après le premier import du SIB.'}
            </p>
          )}
        </div>
      )}

      {data && data.items.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Client</th>
                <th scope="col">Téléphone</th>
                <th scope="col">Agence</th>
                <th scope="col">Segment</th>
                <th scope="col">KYC</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link className="row-link" to={`/clients/${c.id}`}>
                      {customerName(c)}
                    </Link>
                    <span className="sub">
                      {c.kind === 'COMPANY' ? 'Personne morale' : 'Particulier'}, n°{'\u00a0'}{c.external_ref}
                    </span>
                  </td>
                  <td className="nowrap">{phone(c.phone)}</td>
                  <td>{c.branch_code ?? '—'}</td>
                  <td>{c.segment ?? '—'}</td>
                  <td>
                    <span className={`tag tag-${KYC[c.kyc_status].tone}`}>{KYC[c.kyc_status].label}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && pages > 1 && (
        <nav className="pager" aria-label="Pages de résultats">
          <button type="button" disabled={page <= 1} onClick={() => goTo(page - 1)}>
            Page précédente
          </button>
          <span>
            Page {page} sur {pages}
          </span>
          <button type="button" disabled={page >= pages} onClick={() => goTo(page + 1)}>
            Page suivante
          </button>
        </nav>
      )}
    </>
  );
}
