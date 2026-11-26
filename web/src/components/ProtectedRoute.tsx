import type { ReactNode } from 'react';
import { Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth, type TenantRole } from '../lib/auth-context';
import { Alert, Button, Card, CardContent, Spinner } from './Ui';

export interface ProtectedRouteProps {
  allowedTenantRoles?: TenantRole[];
  requirePlatformAdmin?: boolean;
  allowWithoutMembership?: boolean;
  children?: ReactNode;
}

export function ProtectedRoute({
  allowedTenantRoles,
  requirePlatformAdmin = false,
  allowWithoutMembership = false,
  children,
}: ProtectedRouteProps) {
  const { user, memberships, activeMembership, isLoading, isAuthenticated } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-slate-600">
        <Spinner size="lg" />
        <p className="text-sm font-medium">Verifying your session...</p>
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (requirePlatformAdmin && user.platformRole !== 'PLATFORM_SUPER_ADMIN') {
    return (
      <Card className="mx-auto max-w-lg">
        <CardContent className="space-y-4">
          <Alert variant="error" title="Access restricted">
            This area requires platform administrator privileges.
          </Alert>
          <Link to="/">
            <Button variant="secondary" size="sm">
              Return home
            </Button>
          </Link>
        </CardContent>
      </Card>
    );
  }

  if (allowedTenantRoles && allowedTenantRoles.length > 0) {
    const hasMatchingActiveRole =
      activeMembership &&
      activeMembership.status === 'ACTIVE' &&
      allowedTenantRoles.includes(activeMembership.role);

    const hasAnyMatchingRole = memberships.some(
      (m) => m.status === 'ACTIVE' && allowedTenantRoles.includes(m.role),
    );

    const allowedForOnboarding = allowWithoutMembership && memberships.length === 0;

    if (!hasMatchingActiveRole && !hasAnyMatchingRole && !allowedForOnboarding) {
      return (
        <Card className="mx-auto max-w-lg">
          <CardContent className="space-y-4">
            <Alert variant="error" title="Insufficient permissions">
              You do not have an active {allowedTenantRoles.join(' or ')} role required to
              view this page.
            </Alert>
            <div className="flex gap-2">
              <Link to="/discover">
                <Button variant="secondary" size="sm">
                  Discover businesses
                </Button>
              </Link>
              <Link to="/customer">
                <Button variant="primary" size="sm">
                  My Bookings
                </Button>
              </Link>
            </div>
          </CardContent>
        </Card>
      );
    }
  }

  return children ? <>{children}</> : <Outlet />;
}
