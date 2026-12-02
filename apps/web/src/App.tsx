import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Layout } from './Layout';
import { CustomerDetail } from './pages/CustomerDetail';
import { ComplaintDetail } from './pages/ComplaintDetail';
import { Complaints } from './pages/Complaints';
import { Compliance } from './pages/Compliance';
import { Customers } from './pages/Customers';
import { Campaigns } from './pages/Campaigns';
import { CollectionDetail } from './pages/CollectionDetail';
import { Collections } from './pages/Collections';
import { LoanDetail } from './pages/LoanDetail';
import { Loans } from './pages/Loans';
import { Pipeline } from './pages/Pipeline';
import { Portfolio } from './pages/Portfolio';
import { Imports } from './pages/Imports';
import { Dashboard } from './pages/Dashboard';
import { CampaignDetail } from './pages/CampaignDetail';
import { Insurance } from './pages/Insurance';
import { PolicyDetail } from './pages/PolicyDetail';
import { ClaimDetail, Claims } from './pages/Claims';
import { Login, LoginCallback } from './pages/Login';
import { hasRole, loadSession } from './session';

function RequireSession({ children }: { children: JSX.Element }) {
  const location = useLocation();
  return loadSession() ? children : <Navigate to="/connexion" replace state={{ from: location.pathname }} />;
}

export function App() {
  useLocation(); // relit la session à chaque navigation (connexion, déconnexion)
  const session = loadSession();
  return (
    <Routes>
      <Route path="/connexion" element={<Login />} />
      <Route path="/connexion/retour" element={<LoginCallback />} />
      <Route
        element={
          <RequireSession>
            <Layout />
          </RequireSession>
        }
      >
        <Route path="/" element={<Navigate to={hasRole(session, 'charge-clientele') ? '/portefeuille' : hasRole(session, 'analyste-credit') ? '/credits' : hasRole(session, 'gestionnaire-sinistres') ? '/sinistres' : hasRole(session, 'jatigi-admin', 'conformite') ? '/pilotage' : '/clients'} replace />} />
        {hasRole(session, 'charge-clientele', 'jatigi-admin') && <Route path="/portefeuille" element={<Portfolio />} />}
        <Route path="/ventes" element={<Pipeline />} />
        <Route path="/credits" element={<Loans />} />
        <Route path="/credits/:id" element={<LoanDetail />} />
        {hasRole(session, 'charge-clientele', 'conformite', 'jatigi-admin') && <Route path="/recouvrement" element={<Collections />} />}
        {hasRole(session, 'charge-clientele', 'conformite', 'jatigi-admin') && <Route path="/recouvrement/:id" element={<CollectionDetail />} />}
        {hasRole(session, 'jatigi-admin', 'conformite') && <Route path="/campagnes" element={<Campaigns />} />}
        {hasRole(session, 'jatigi-admin', 'conformite') && <Route path="/campagnes/:id" element={<CampaignDetail />} />}
        {hasRole(session, 'jatigi-admin', 'conformite') && <Route path="/pilotage" element={<Dashboard />} />}
        <Route path="/assurance" element={<Insurance />} />
        <Route path="/assurance/polices/:id" element={<PolicyDetail />} />
        <Route path="/sinistres" element={<Claims />} />
        <Route path="/sinistres/:id" element={<ClaimDetail />} />
        <Route path="/clients" element={<Customers />} />
        <Route path="/clients/:id" element={<CustomerDetail />} />
        <Route path="/reclamations" element={<Complaints />} />
        <Route path="/reclamations/:id" element={<ComplaintDetail />} />
        {hasRole(session, 'jatigi-admin', 'conformite') && <Route path="/conformite" element={<Compliance />} />}
        {hasRole(session, 'jatigi-admin', 'conformite') && <Route path="/imports" element={<Imports />} />}
        <Route path="*" element={<Navigate to="/clients" replace />} />
      </Route>
    </Routes>
  );
}
