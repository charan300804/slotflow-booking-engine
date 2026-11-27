import {
  ArrowRightLeft,
  Building2,
  CalendarCheck,
  CalendarClock,
  ChevronDown,
  Compass,
  ExternalLink,
  LogIn,
  LogOut,
  Menu,
  PlusCircle,
  ShieldCheck,
  ShieldOff,
  UserCog,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth-context';
import { Badge, buttonClassName, cn } from './Ui';

function getInitials(fullName: string): string {
  const parts = fullName
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) {
    return 'U';
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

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
  const location = useLocation();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<'logout' | 'logoutAll' | null>(null);

  const mobileTriggerRef = useRef<HTMLButtonElement | null>(null);
  const accountMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const accountTriggerRef = useRef<HTMLButtonElement | null>(null);
  const wasMobileOpenRef = useRef(false);

  const activeAdminMembership = useMemo(
    () =>
      memberships.find(
        (m) => m.role === 'TENANT_ADMIN' && m.status === 'ACTIVE',
      ) ?? null,
    [memberships],
  );
  const activeProviderMembership = useMemo(
    () =>
      memberships.find(
        (m) =>
          (m.role === 'PROVIDER' || m.role === 'TENANT_ADMIN') &&
          m.status === 'ACTIVE',
      ) ?? null,
    [memberships],
  );

  const isCurrentAdmin =
    activeMembership?.status === 'ACTIVE' && activeMembership.role === 'TENANT_ADMIN';
  const isCurrentProvider =
    activeMembership?.status === 'ACTIVE' &&
    (activeMembership.role === 'PROVIDER' || activeMembership.role === 'TENANT_ADMIN');
  const isPlatformAdmin = user?.platformRole === 'PLATFORM_SUPER_ADMIN';

  const closeMobileMenu = useCallback((restoreFocus = false) => {
    setMobileMenuOpen(false);
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        mobileTriggerRef.current?.focus();
      });
    }
  }, []);

  // Close menus on route changes.
  useEffect(() => {
    setMobileMenuOpen(false);
    setAccountMenuOpen(false);
  }, [location.pathname, location.search]);

  // Mobile drawer Escape handling + scroll lock + focus cleanup.
  useEffect(() => {
    if (!mobileMenuOpen) {
      if (wasMobileOpenRef.current) {
        wasMobileOpenRef.current = false;
      }
      return;
    }

    wasMobileOpenRef.current = true;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMobileMenu(true);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [mobileMenuOpen, closeMobileMenu]);

  // Account dropdown outside-click + Escape handling.
  useEffect(() => {
    if (!accountMenuOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (
        accountMenuContainerRef.current &&
        !accountMenuContainerRef.current.contains(event.target as Node)
      ) {
        setAccountMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setAccountMenuOpen(false);
        accountTriggerRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [accountMenuOpen]);

  const handleLogout = async () => {
    setBusyAction('logout');
    try {
      await logout();
      setAccountMenuOpen(false);
      setMobileMenuOpen(false);
      navigate('/login');
    } finally {
      setBusyAction(null);
    }
  };

  const handleLogoutAll = async () => {
    setBusyAction('logoutAll');
    try {
      await logoutAll();
      setAccountMenuOpen(false);
      setMobileMenuOpen(false);
      navigate('/login');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSwitchWorkspaceAndGo = (tenantId: string, path: string) => {
    setActiveTenantId(tenantId);
    setMobileMenuOpen(false);
    setAccountMenuOpen(false);
    navigate(path);
  };

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
      isActive
        ? 'bg-teal-50 text-[#0F766E]'
        : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900',
    );

  const initials = user ? getInitials(user.fullName) : '';

  return (
    <div className="flex min-h-screen flex-col bg-canvas text-ink">
      <header className="sticky top-0 z-30 border-b border-slate-200/90 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-5">
            <Link
              to="/"
              className="flex shrink-0 items-center gap-2.5 font-display text-lg font-bold tracking-tight text-slate-900"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0F766E] text-white shadow-xs">
                <CalendarCheck className="h-4 w-4" aria-hidden="true" />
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

              {isAuthenticated && isCurrentProvider ? (
                <NavLink to="/provider" className={navLinkClass}>
                  <Users className="h-4 w-4" aria-hidden="true" />
                  <span>Provider</span>
                </NavLink>
              ) : isAuthenticated && activeProviderMembership ? (
                <button
                  type="button"
                  onClick={() =>
                    handleSwitchWorkspaceAndGo(activeProviderMembership.tenantId, '/provider')
                  }
                  title={`Switch workspace to ${activeProviderMembership.tenantName} and open Provider view`}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
                >
                  <ArrowRightLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Provider</span>
                </button>
              ) : null}

              {isAuthenticated && isCurrentAdmin ? (
                <NavLink to="/admin" className={navLinkClass}>
                  <Building2 className="h-4 w-4" aria-hidden="true" />
                  <span>Admin</span>
                </NavLink>
              ) : isAuthenticated && activeAdminMembership ? (
                <button
                  type="button"
                  onClick={() =>
                    handleSwitchWorkspaceAndGo(activeAdminMembership.tenantId, '/admin')
                  }
                  title={`Switch workspace to ${activeAdminMembership.tenantName} and open Business Admin`}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
                >
                  <ArrowRightLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Admin</span>
                </button>
              ) : null}

              {isAuthenticated && !isCurrentAdmin ? (
                <NavLink to="/admin" className={navLinkClass}>
                  <PlusCircle className="h-4 w-4" aria-hidden="true" />
                  <span>Open a Business</span>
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
                <div className="relative">
                  <select
                    id="header-tenant-switcher"
                    value={activeTenantId ?? ''}
                    onChange={(e) => setActiveTenantId(e.target.value || null)}
                    className="h-9 max-w-52 appearance-none rounded-lg border border-slate-300 bg-white pl-3 pr-8 text-sm font-medium text-slate-800 transition-colors focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-teal-600/20"
                  >
                    {memberships.map((m) => (
                      <option key={m.tenantId} value={m.tenantId}>
                        {m.tenantName} ({m.role})
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-600"
                    aria-hidden="true"
                  />
                </div>

                {activeMembership?.tenantSlug ? (
                  <Link
                    to={`/t/${activeMembership.tenantSlug}`}
                    className={buttonClassName({
                      variant: 'secondary',
                      size: 'sm',
                      className: 'h-9 whitespace-nowrap',
                    })}
                    title={`View ${activeMembership.tenantName} public storefront`}
                  >
                    <span>View Storefront</span>
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                ) : null}
              </div>
            ) : null}

            {isAuthenticated && user ? (
              <div
                ref={accountMenuContainerRef}
                className="relative border-l border-slate-200 pl-3"
              >
                <button
                  ref={accountTriggerRef}
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={accountMenuOpen}
                  onClick={() => setAccountMenuOpen((prev) => !prev)}
                  className="inline-flex items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E]"
                >
                  <span
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-teal-50 text-xs font-semibold text-[#0F766E] ring-1 ring-teal-200"
                    aria-hidden="true"
                  >
                    {initials}
                  </span>
                  <span className="hidden max-w-32 truncate text-sm font-medium text-slate-900 lg:inline">
                    {user.fullName}
                  </span>
                  <ChevronDown
                    className={cn(
                      'h-4 w-4 text-slate-600 transition-transform',
                      accountMenuOpen ? 'rotate-180' : undefined,
                    )}
                    aria-hidden="true"
                  />
                </button>

                {accountMenuOpen ? (
                  <div
                    role="menu"
                    aria-label="Account menu"
                    className="absolute right-0 mt-2 w-64 origin-top-right rounded-xl border border-slate-200 bg-white py-1.5 shadow-xl"
                  >
                    <div className="border-b border-slate-100 px-4 py-2.5">
                      <p className="truncate text-sm font-semibold text-slate-900">
                        {user.fullName}
                      </p>
                      <p className="truncate text-xs text-slate-600">{user.email}</p>
                      <div className="mt-1.5">
                        {activeMembership ? (
                          <Badge variant="info">{activeMembership.role}</Badge>
                        ) : (
                          <Badge variant="neutral">{user.platformRole}</Badge>
                        )}
                      </div>
                    </div>

                    <div className="py-1">
                      <Link
                        to="/account"
                        role="menuitem"
                        onClick={() => setAccountMenuOpen(false)}
                        className="flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900"
                      >
                        <UserCog className="h-4 w-4 text-slate-600" aria-hidden="true" />
                        <span>Account &amp; Security</span>
                      </Link>

                      {activeMembership?.tenantSlug ? (
                        <Link
                          to={`/t/${activeMembership.tenantSlug}`}
                          role="menuitem"
                          onClick={() => setAccountMenuOpen(false)}
                          className="flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900"
                        >
                          <ExternalLink className="h-4 w-4 text-slate-600" aria-hidden="true" />
                          <span>View Storefront</span>
                        </Link>
                      ) : null}

                      <Link
                        to="/admin"
                        role="menuitem"
                        onClick={() => setAccountMenuOpen(false)}
                        className="flex items-center gap-2.5 px-4 py-2 text-sm text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900"
                      >
                        <Building2 className="h-4 w-4 text-slate-600" aria-hidden="true" />
                        <span>
                          {activeAdminMembership ? 'Business Admin' : 'Open a Business'}
                        </span>
                      </Link>
                    </div>

                    <div className="border-t border-slate-100 py-1">
                      <button
                        type="button"
                        role="menuitem"
                        disabled={busyAction !== null}
                        onClick={handleLogout}
                        className="flex w-full items-center gap-2.5 px-4 py-2 text-left text-sm text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50"
                      >
                        <LogOut className="h-4 w-4 text-slate-600" aria-hidden="true" />
                        <span>{busyAction === 'logout' ? 'Logging out...' : 'Log out'}</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={busyAction !== null}
                        onClick={handleLogoutAll}
                        className="flex w-full items-center gap-2.5 px-4 py-2 text-left text-sm text-rose-700 transition-colors hover:bg-rose-50 disabled:opacity-50"
                      >
                        <ShieldOff className="h-4 w-4" aria-hidden="true" />
                        <span>
                          {busyAction === 'logoutAll'
                            ? 'Revoking sessions...'
                            : 'Log out all devices'}
                        </span>
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Link
                  to="/login"
                  className={buttonClassName({ variant: 'ghost', size: 'sm' })}
                >
                  <LogIn className="h-4 w-4" aria-hidden="true" />
                  <span>Sign in</span>
                </Link>
                <Link
                  to="/register"
                  className={buttonClassName({ variant: 'primary', size: 'sm' })}
                >
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                  <span>Get started</span>
                </Link>
              </div>
            )}
          </div>

          <button
            ref={mobileTriggerRef}
            type="button"
            className="inline-flex items-center justify-center rounded-lg p-2 text-slate-700 transition-colors hover:bg-slate-100 md:hidden"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-nav-drawer"
            onClick={() =>
              mobileMenuOpen ? closeMobileMenu(true) : setMobileMenuOpen(true)
            }
          >
            {mobileMenuOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      {mobileMenuOpen ? (
        <div className="fixed inset-0 top-16 z-40 md:hidden">
          <div
            className="fixed inset-0 top-16 bg-slate-900/45 backdrop-blur-[1px]"
            aria-hidden="true"
            onClick={() => closeMobileMenu(true)}
          />
          <div
            id="mobile-nav-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Mobile navigation"
            className="relative z-10 max-h-[calc(100dvh-4rem)] overflow-y-auto overscroll-contain border-b border-slate-200 bg-white px-4 py-4 shadow-xl"
          >
            <nav className="flex flex-col gap-1" aria-label="Mobile navigation links">
              <NavLink
                to="/discover"
                className={navLinkClass}
                onClick={() => closeMobileMenu(false)}
              >
                <Compass className="h-4 w-4" aria-hidden="true" />
                <span>Discover</span>
              </NavLink>

              {isAuthenticated ? (
                <NavLink
                  to="/customer"
                  className={navLinkClass}
                  onClick={() => closeMobileMenu(false)}
                >
                  <CalendarClock className="h-4 w-4" aria-hidden="true" />
                  <span>My Bookings</span>
                </NavLink>
              ) : null}

              {isAuthenticated && isCurrentProvider ? (
                <NavLink
                  to="/provider"
                  className={navLinkClass}
                  onClick={() => closeMobileMenu(false)}
                >
                  <Users className="h-4 w-4" aria-hidden="true" />
                  <span>Provider</span>
                </NavLink>
              ) : isAuthenticated && activeProviderMembership ? (
                <button
                  type="button"
                  onClick={() =>
                    handleSwitchWorkspaceAndGo(activeProviderMembership.tenantId, '/provider')
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-left text-sm font-medium text-slate-700 hover:bg-slate-100"
                >
                  <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Switch to Provider ({activeProviderMembership.tenantName})</span>
                </button>
              ) : null}

              {isAuthenticated && isCurrentAdmin ? (
                <NavLink
                  to="/admin"
                  className={navLinkClass}
                  onClick={() => closeMobileMenu(false)}
                >
                  <Building2 className="h-4 w-4" aria-hidden="true" />
                  <span>Business Admin</span>
                </NavLink>
              ) : isAuthenticated && activeAdminMembership ? (
                <button
                  type="button"
                  onClick={() =>
                    handleSwitchWorkspaceAndGo(activeAdminMembership.tenantId, '/admin')
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-left text-sm font-medium text-slate-700 hover:bg-slate-100"
                >
                  <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Switch to Admin ({activeAdminMembership.tenantName})</span>
                </button>
              ) : null}

              {isAuthenticated && !isCurrentAdmin ? (
                <NavLink
                  to="/admin"
                  className={navLinkClass}
                  onClick={() => closeMobileMenu(false)}
                >
                  <PlusCircle className="h-4 w-4" aria-hidden="true" />
                  <span>Open a Business</span>
                </NavLink>
              ) : null}

              {isAuthenticated && isPlatformAdmin ? (
                <NavLink
                  to="/platform"
                  className={navLinkClass}
                  onClick={() => closeMobileMenu(false)}
                >
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>Platform</span>
                </NavLink>
              ) : null}
            </nav>

            {isAuthenticated && memberships.length > 0 ? (
              <div className="mt-4 space-y-2.5 border-t border-slate-100 pt-4">
                <div>
                  <label
                    htmlFor="mobile-tenant-switcher"
                    className="mb-1.5 block text-xs font-medium text-slate-600"
                  >
                    Active workspace
                  </label>
                  <div className="relative">
                    <select
                      id="mobile-tenant-switcher"
                      value={activeTenantId ?? ''}
                      onChange={(e) => setActiveTenantId(e.target.value || null)}
                      className="h-10 w-full appearance-none rounded-lg border border-slate-300 bg-white pl-3 pr-9 text-sm text-slate-900"
                    >
                      {memberships.map((m) => (
                        <option key={m.tenantId} value={m.tenantId}>
                          {m.tenantName} ({m.role})
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-600"
                      aria-hidden="true"
                    />
                  </div>
                </div>

                {activeMembership?.tenantSlug ? (
                  <Link
                    to={`/t/${activeMembership.tenantSlug}`}
                    onClick={() => closeMobileMenu(false)}
                    className={buttonClassName({
                      variant: 'secondary',
                      size: 'sm',
                      className: 'w-full justify-between',
                    })}
                  >
                    <span>View Storefront</span>
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                ) : null}
              </div>
            ) : null}

            <div className="mt-4 flex flex-col gap-2.5 border-t border-slate-100 pt-4">
              {isAuthenticated && user ? (
                <>
                  <div className="flex items-center gap-3">
                    <span
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-teal-50 text-xs font-semibold text-[#0F766E] ring-1 ring-teal-200"
                      aria-hidden="true"
                    >
                      {initials}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900">
                        {user.fullName}
                      </p>
                      <p className="truncate text-xs text-slate-600">{user.email}</p>
                    </div>
                  </div>

                  <Link
                    to="/account"
                    onClick={() => closeMobileMenu(false)}
                    className={buttonClassName({
                      variant: 'secondary',
                      size: 'sm',
                      className: 'w-full justify-start',
                    })}
                  >
                    <UserCog className="h-4 w-4" aria-hidden="true" />
                    <span>Account &amp; Security</span>
                  </Link>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={handleLogout}
                      className={buttonClassName({
                        variant: 'secondary',
                        size: 'sm',
                        className: 'flex-1',
                      })}
                    >
                      <LogOut className="h-4 w-4" aria-hidden="true" />
                      <span>{busyAction === 'logout' ? 'Logging out...' : 'Log out'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={handleLogoutAll}
                      className={buttonClassName({
                        variant: 'danger',
                        size: 'sm',
                        className: 'flex-1',
                      })}
                    >
                      <ShieldOff className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {busyAction === 'logoutAll' ? 'Revoking...' : 'Log out all'}
                      </span>
                    </button>
                  </div>
                </>
              ) : (
                <div className="flex gap-2">
                  <Link
                    to="/login"
                    onClick={() => closeMobileMenu(false)}
                    className={buttonClassName({
                      variant: 'secondary',
                      size: 'sm',
                      className: 'flex-1',
                    })}
                  >
                    Sign in
                  </Link>
                  <Link
                    to="/register"
                    onClick={() => closeMobileMenu(false)}
                    className={buttonClassName({
                      variant: 'primary',
                      size: 'sm',
                      className: 'flex-1',
                    })}
                  >
                    Get started
                  </Link>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}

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
