import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { Bogolan } from './Bogolan';
import { clearSession, getAuthConfig, hasRole, loadSession, ROLE_LABELS, userManager } from './session';

export function Layout() {
  const session = loadSession()!;
  const navigate = useNavigate();

  async function signOut() {
    clearSession();
    const cfg = await getAuthConfig().catch(() => null);
    if (cfg?.mode === 'keycloak') await userManager(cfg).signoutRedirect().catch(() => navigate('/connexion'));
    else navigate('/connexion');
  }

  const role = session.roles.map((r) => ROLE_LABELS[r]).find(Boolean) ?? 'Utilisateur';

  return (
    <div className="shell">
      <a className="skip" href="#contenu">Aller au contenu</a>
      <aside className="side">
        <Bogolan className="side-band" />
        <div className="side-body">
          <p className="brand">Jatigi</p>
          <p className="brand-line">Chaque client est un hôte</p>
          <nav aria-label="Navigation principale">
            {hasRole(session, 'jatigi-admin', 'conformite') && <NavLink to="/pilotage">Pilotage</NavLink>}
            {hasRole(session, 'charge-clientele', 'jatigi-admin') && <NavLink to="/portefeuille">Mon portefeuille</NavLink>}
            <NavLink to="/clients">Clients</NavLink>
            <NavLink to="/ventes">Ventes</NavLink>
            <NavLink to="/credits">Crédits</NavLink>
            <NavLink to="/assurance">Assurance</NavLink>
            <NavLink to="/sinistres">Sinistres</NavLink>
            {hasRole(session, 'charge-clientele', 'conformite', 'jatigi-admin') && <NavLink to="/recouvrement">Recouvrement</NavLink>}
            {hasRole(session, 'jatigi-admin', 'conformite') && <NavLink to="/campagnes">Campagnes</NavLink>}
            <NavLink to="/reclamations">Réclamations</NavLink>
            {hasRole(session, 'jatigi-admin', 'conformite') && <NavLink to="/conformite">Conformité</NavLink>}
            {hasRole(session, 'jatigi-admin', 'conformite') && <NavLink to="/imports">Imports SIB</NavLink>}
          </nav>
          <div className="who">
            <p className="who-name">{session.username}</p>
            <p className="who-meta">
              {role}, {session.institution}
            </p>
            <button type="button" className="link-button" onClick={signOut}>
              Se déconnecter
            </button>
          </div>
        </div>
      </aside>
      <main id="contenu" className="main">
        {session.kind === 'dev' && (
          <p className="demo-banner">Instance de démonstration : toutes les données affichées sont fictives.</p>
        )}
        <Outlet />
      </main>
    </div>
  );
}
