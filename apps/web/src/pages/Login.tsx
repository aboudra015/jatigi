import { FormEvent, useEffect, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Bogolan } from '../Bogolan';
import { AuthConfig, getAuthConfig, ROLE_LABELS, saveSession, sessionFromAccessToken, userManager } from '../session';

export function Login() {
  const [cfg, setCfg] = useState<AuthConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from ?? '/clients';

  const [username, setUsername] = useState('');
  const [institution, setInstitution] = useState('BOA-ML');
  const [role, setRole] = useState('charge-clientele');
  const [devToken, setDevToken] = useState('');

  useEffect(() => {
    getAuthConfig().then(setCfg, (e: Error) => setError(e.message));
  }, []);

  function submitDev(e: FormEvent) {
    e.preventDefault();
    saveSession({
      kind: 'dev',
      username: username.trim(),
      institution: institution.trim().toUpperCase(),
      roles: [role],
      devToken: devToken.trim() || undefined,
    });
    navigate(from, { replace: true });
  }

  return (
    <div className="login">
      <Bogolan className="login-band" />
      <section className="login-panel" aria-labelledby="login-title">
        <p className="brand brand-dark">Jatigi</p>
        <h1 id="login-title">Connexion</h1>
        {params.get('expiree') && <p className="notice">Votre session a expiré ou a été refusée. Connectez-vous à nouveau.</p>}
        {error && <p className="notice notice-bad">{error}</p>}
        {!cfg && !error && <p className="muted">Chargement…</p>}

        {cfg?.mode === 'keycloak' && (
          <>
            <p>Utilisez l’identifiant fourni par votre institution.</p>
            <button type="button" className="primary" onClick={() => userManager(cfg).signinRedirect()}>
              Se connecter avec mon compte
            </button>
          </>
        )}

        {cfg?.mode === 'dev' && (
          <form onSubmit={submitDev} className="form">
            <p className="muted">
              Instance de démonstration : indiquez qui vous êtes et le rôle à essayer. Les données sont fictives.
            </p>
            <label>
              Votre nom
              <input required value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="name" />
            </label>
            <label>
              Code de l’institution
              <input required value={institution} onChange={(e) => setInstitution(e.target.value)} />
            </label>
            <label>
              Rôle
              <select value={role} onChange={(e) => setRole(e.target.value)}>
                {Object.entries(ROLE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {cfg.tokenRequired && (
              <label>
                Code d’accès à la démo
                <input required type="password" value={devToken} onChange={(e) => setDevToken(e.target.value)} autoComplete="off" />
              </label>
            )}
            <button type="submit" className="primary">
              Entrer
            </button>
          </form>
        )}
      </section>
    </div>
  );
}

/** Retour de Keycloak après connexion : échange du code contre le jeton. */
export function LoginCallback() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getAuthConfig()
      .then(async (cfg) => {
        if (cfg.mode !== 'keycloak') throw new Error('Connexion Keycloak non configurée.');
        const user = await userManager(cfg).signinRedirectCallback();
        saveSession(sessionFromAccessToken(user.access_token));
        navigate('/clients', { replace: true });
      })
      .catch((e: Error) => setError(`La connexion a échoué : ${e.message}`));
  }, [navigate]);

  return <div className="login-panel">{error ? <p className="notice notice-bad">{error}</p> : <p>Connexion en cours…</p>}</div>;
}
