import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { ProtectedRoute } from './components/ProtectedRoute';
import { AuthProvider } from './lib/auth-context';
import { AcceptInvitePage } from './pages/auth/AcceptInvitePage';
import { AccountSecurityPage } from './pages/auth/AccountSecurityPage';
import { ForgotPasswordPage } from './pages/auth/ForgotPasswordPage';
import { LoginPage } from './pages/auth/LoginPage';
import { RegisterPage } from './pages/auth/RegisterPage';
import { ResetPasswordPage } from './pages/auth/ResetPasswordPage';
import { PlatformAdminDashboard } from './pages/dashboards/PlatformAdminDashboard';
import { ProviderDashboard } from './pages/dashboards/ProviderDashboard';
import { TenantAdminDashboard } from './pages/dashboards/TenantAdminDashboard';
import { BookingCheckoutPage } from './pages/public/BookingCheckoutPage';
import { CustomerDashboardPage } from './pages/public/CustomerDashboardPage';
import { DiscoverPage } from './pages/public/DiscoverPage';
import { LandingPage } from './pages/public/LandingPage';
import { TenantProfilePage } from './pages/public/TenantProfilePage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/" element={<LandingPage />} />
              <Route path="/discover" element={<DiscoverPage />} />
              <Route path="/t/:tenantSlug" element={<TenantProfilePage />} />
              <Route path="/t/:tenantSlug/book" element={<BookingCheckoutPage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/reset-password" element={<ResetPasswordPage />} />
              <Route path="/accept-invite" element={<AcceptInvitePage />} />
              <Route path="/accept-invitation" element={<AcceptInvitePage />} />

              <Route element={<ProtectedRoute />}>
                <Route path="/account" element={<AccountSecurityPage />} />
                <Route path="/customer" element={<CustomerDashboardPage />} />
                <Route path="/admin" element={<TenantAdminDashboard />} />
              </Route>

              <Route
                element={<ProtectedRoute allowedTenantRoles={['PROVIDER', 'TENANT_ADMIN']} />}
              >
                <Route path="/provider" element={<ProviderDashboard />} />
              </Route>

              <Route element={<ProtectedRoute requirePlatformAdmin />}>
                <Route path="/platform" element={<PlatformAdminDashboard />} />
              </Route>

              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}

export default App;
