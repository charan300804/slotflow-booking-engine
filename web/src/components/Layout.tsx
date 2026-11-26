import {
  Building2,
  CalendarCheck,
  CalendarClock,
  Compass,
  LogIn,
  LogOut,
  Menu,
  ShieldCheck,
  ShieldOff,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth-context';
import { Badge, Button, cn } from './Ui';

export function Layout({ children }: { children?: ReactNode }) {
  const {
    user,
    memberships,
    activeTenantId,
    setActiveTenantId,
    activeMembership,
    isAuthenticated,
    logout,
    logoutAll,
  } = useAuth();
  const navigate = useNavigate();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<'logout' | 'logoutAll' | null>(null);

  const hasAdminRole = memberships.some(
    (m) => m.role === 'TENANT_ADMIN' && m.status === 'ACTIVE',
  );
  const hasProviderRole = memberships.some(
    (m) => (m.role === 'PROVIDER' || m.role === 'TENANT_ADMIN') && m.status === 'ACTIVE',
  );
  const isPlatformAdmin = user?.platformRole === 'PLATFORM_SUPER_ADMIN';

  const handleLogout = async () => {
    setBusyAction('logout');
    try {
      await logout();
      navigate('/login');
    } finally {
      setBusyAction(null);
      setMobileMenuOpen(false);
    }
  };

  const handleLogoutAll = async () => {
    setBusyAction('logoutAll');
    try {
      await logoutAll();
      navigate('/login');
    } finally {
      setBusyAction(null);
      setMobileMenuOpen(false);
    }
  };

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
      isActive
        ? 'bg-blue-50 text-blue-800'
        : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900',
    );

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-6">
            <Link
              to="/"
              className="flex items-center gap-2 text-lg font-bold tracking-tight text-slate-900"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-700 text-white">
                <CalendarCheck className="h-5 w-5" aria-hidden="true" />
              </span>
              <span>SlotFlow</span>
            </Link>

            <nav className="hidden items-center gap-1 md:flex" aria-label="Main navigation">
              <NavLink to="/discover" className={navLinkClass}>
                <Compass className="h-4 w-4" aria-hidden="true" />
                <span>Discover</span>
              </NavLink>

              {isAuthenticated ? (
                <NavLink to="/customer" className={navLinkClass}>
                  <CalendarClock className="h-4 w-4" aria-hidden="true" />
                  <span>My Bookings</span>
                </NavLink>
              ) : null}

              {isAuthenticated && hasProviderRole ? (
                <NavLink to="/provider" className={navLinkClass}>
                  <Users className="h-4 w-4" aria-hidden="true" />
                  <span>Provider</span>
                </NavLink>
              ) : null}

              {isAuthenticated && (hasAdminRole || memberships.length === 0) ? (
                <NavLink to="/admin" className={navLinkClass}>
                  <Building2 className="h-4 w-4" aria-hidden="true" />
                  <span>{hasAdminRole ? 'Business Admin' : 'Create Business'}</span>
                </NavLink>
              ) : null}

              {isAuthenticated && isPlatformAdmin ? (
                <NavLink to="/platform" className={navLinkClass}>
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>Platform</span>
                </NavLink>
              ) : null}
            </nav>
          </div>

          <div className="hidden items-center gap-3 md:flex">
            {isAuthenticated && memberships.length > 0 ? (
              <div className="flex items-center gap-2">
                <label htmlFor="header-tenant-switcher" className="sr-only">
                  Active workspace
                </label>
                <select
                  id="header-tenant-switcher"
                  value={activeTenantId ?? ''}
                  onChange={(e) => setActiveTenantId(e.target.value || null)}
                  className="h-9 max-w-52 rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-medium text-slate-800 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-200"
                >
                  {memberships.map((m) => (
                    <option key={m.tenantId} value={m.tenantId}>
                      {m.tenantName} ({m.role})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            {isAuthenticated && user ? (
              <div className="flex items-center gap-2 border-l border-slate-200 pl-3">
                <div className="text-right">
                  <p className="text-sm font-medium text-slate-900">{user.fullName}</p>
                  <div className="flex items-center justify-end gap-1">
                    {activeMembership ? (
                      <Badge variant="info">{activeMembership.role}</Badge>
                    ) : (
                      <Badge variant="neutral">{user.platformRole}</Badge>
                    )}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleLogout}
                  loading={busyAction === 'logout'}
                  title="Sign out of this session"
                >
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  <span>Logout</span>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleLogoutAll}
                  loading={busyAction === 'logoutAll'}
                  title="Revoke all active sessions"
                >
                  <ShieldOff className="h-4 w-4" aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">Logout All</span>
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Link to="/login">
                  <Button variant="ghost" size="sm">
                    <LogIn className="h-4 w-4" aria-hidden="true" />
                    <span>Sign in</span>
                  </Button>
                </Link>
                <Link to="/register">
                  <Button variant="primary" size="sm">
                    <UserPlus className="h-4 w-4" aria-hidden="true" />
                    <span>Get started</span>
                  </Button>
                </Link>
              </div>
            )}
          </div>

          <button
            type="button"
            className="inline-flex items-center justify-center rounded-lg p-2 text-slate-700 hover:bg-slate-100 md:hidden"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen((prev) => !prev)}
          >
            {mobileMenuOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>

        {mobileMenuOpen ? (
          <div className="border-t border-slate-200 bg-white px-4 py-4 md:hidden">
            <nav className="flex flex-col gap-1" aria-label="Mobile navigation">
              <NavLink
                to="/discover"
                className={navLinkClass}
                onClick={() => setMobileMenuOpen(false)}
              >
                <Compass className="h-4 w-4" aria-hidden="true" />
                <span>Discover</span>
              </NavLink>

              {isAuthenticated ? (
                <NavLink
                  to="/customer"
                  className={navLinkClass}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  <CalendarClock className="h-4 w-4" aria-hidden="true" />
                  <span>My Bookings</span>
                </NavLink>
              ) : null}

              {isAuthenticated && hasProviderRole ? (
                <NavLink
                  to="/provider"
                  className={navLinkClass}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  <Users className="h-4 w-4" aria-hidden="true" />
                  <span>Provider</span>
                </NavLink>
              ) : null}

              {isAuthenticated && (hasAdminRole || memberships.length === 0) ? (
                <NavLink
                  to="/admin"
                  className={navLinkClass}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  <Building2 className="h-4 w-4" aria-hidden="true" />
                  <span>{hasAdminRole ? 'Business Admin' : 'Create Business'}</span>
                </NavLink>
              ) : null}

              {isAuthenticated && isPlatformAdmin ? (
                <NavLink
                  to="/platform"
                  className={navLinkClass}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>Platform</span>
                </NavLink>
              ) : null}
            </nav>

            {isAuthenticated && memberships.length > 0 ? (
              <div className="mt-4 border-t border-slate-100 pt-4">
                <label
                  htmlFor="mobile-tenant-switcher"
                  className="mb-1.5 block text-xs font-medium text-slate-600"
                >
                  Active workspace
                </label>
                <select
                  id="mobile-tenant-switcher"
                  value={activeTenantId ?? ''}
                  onChange={(e) => setActiveTenantId(e.target.value || null)}
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                >
                  {memberships.map((m) => (
                    <option key={m.tenantId} value={m.tenantId}>
                      {m.tenantName} ({m.role})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <div className="mt-4 flex flex-col gap-2 border-t border-slate-100 pt-4">
              {isAuthenticated && user ? (
                <>
                  <p className="text-sm font-medium text-slate-900">
                    Signed in as {user.fullName}
                  </p>
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      className="flex-1"
                      onClick={handleLogout}
                      loading={busyAction === 'logout'}
                    >
                      <LogOut className="h-4 w-4" aria-hidden="true" />
                      <span>Logout</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="flex-1"
                      onClick={handleLogoutAll}
                      loading={busyAction === 'logoutAll'}
                    >
                      <ShieldOff className="h-4 w-4" aria-hidden="true" />
                      <span>Logout All</span>
                    </Button>
                  </div>
                </>
              ) : (
                <div className="flex gap-2">
                  <Link
                    to="/login"
                    className="flex-1"
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    <Button variant="secondary" size="sm" className="w-full">
                      Sign in
                    </Button>
                  </Link>
                  <Link
                    to="/register"
                    className="flex-1"
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    <Button variant="primary" size="sm" className="w-full">
                      Get started
                    </Button>
                  </Link>
                </div>
              )}
            </div>
          </div>
        ) : null}
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 lg:px-8">
        {children ?? <Outlet />}
      </main>

      <footer className="border-t border-slate-200 bg-white py-6 text-center text-xs text-slate-600">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          SlotFlow Multi-Tenant Booking &amp; Payment Engine
        </div>
      </footer>
    </div>
  );
}
