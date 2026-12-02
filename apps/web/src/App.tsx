import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Layout } from './Layout';
import { CustomerDetail } from './pages/CustomerDetail';
import { ComplaintDetail } from './pages/ComplaintDetail';
import { Complaints } from './pages/Complaints';
import { Compliance } from './pages/Compliance';
import { Customers } from './pages/Customers';
import { Pipeline } from './pages/Pipeline';
import { Portfolio } from './pages/Portfolio';
import { Imports } from './pages/Imports';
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
        <Route path="/" element={<Navigate to={hasRole(session, 'charge-clientele') ? '/portefeuille' : '/clients'} replace />} />
        {hasRole(session, 'charge-clientele', 'jatigi-admin') && <Route path="/portefeuille" element={<Portfolio />} />}
        <Route path="/ventes" element={<Pipeline />} />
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
