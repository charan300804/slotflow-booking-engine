import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { apiFetch, refreshAccessToken, setAccessToken } from './api';
import { disconnectSocket } from './socket';

export type PlatformRole = 'USER' | 'PLATFORM_SUPER_ADMIN';
export type TenantRole = 'TENANT_ADMIN' | 'PROVIDER' | 'CUSTOMER';
export type MembershipStatus = 'ACTIVE' | 'INVITED' | 'SUSPENDED';

export interface UserSummary {
  id: string;
  email: string;
  fullName: string;
  phone?: string;
  platformRole: PlatformRole;
  status: 'ACTIVE' | 'SUSPENDED' | 'DELETED';
  emailVerified: boolean;
  lastLoginAt?: string;
  createdAt: string;
}

export interface UserMembershipSummary {
  membershipId?: string;
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
  role: TenantRole;
  status: MembershipStatus;
}

export interface LoginInput {
  email: string;
  password: string;
  tenantSlug?: string;
}

export interface RegisterInput {
  email: string;
  password: string;
  fullName: string;
  phone?: string;
  tenantSlug?: string;
}

export interface AcceptInvitationInput {
  token: string;
  fullName?: string;
  password?: string;
}

interface AuthSessionPayload {
  user: UserSummary;
  accessToken: string;
  memberships: UserMembershipSummary[];
}

interface MePayload {
  user: UserSummary;
  memberships: UserMembershipSummary[];
}

interface AcceptInvitationPayload {
  user: UserSummary;
  membership: UserMembershipSummary;
  memberships: UserMembershipSummary[];
  accessToken?: string;
}

interface JoinTenantPayload {
  membership: UserMembershipSummary;
  tenant: {
    id: string;
    slug: string;
    name: string;
  };
}

export interface AuthContextValue {
  user: UserSummary | null;
  memberships: UserMembershipSummary[];
  activeTenantId: string | null;
  setActiveTenantId: (tenantId: string | null) => void;
  activeMembership: UserMembershipSummary | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  login: (input: LoginInput) => Promise<{ user: UserSummary; memberships: UserMembershipSummary[] }>;
  register: (
    input: RegisterInput,
  ) => Promise<{ user: UserSummary; memberships: UserMembershipSummary[] }>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  refreshSession: () => Promise<boolean>;
  acceptInvitation: (input: AcceptInvitationInput) => Promise<AcceptInvitationPayload>;
  joinTenant: (tenantSlug: string) => Promise<JoinTenantPayload>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserSummary | null>(null);
  const [memberships, setMemberships] = useState<UserMembershipSummary[]>([]);
  const [activeTenantId, setActiveTenantId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const syncMemberships = useCallback((nextMemberships: UserMembershipSummary[]) => {
    setMemberships(nextMemberships);
    setActiveTenantId((prev) => {
      if (prev && nextMemberships.some((m) => m.tenantId === prev)) {
        return prev;
      }
      return nextMemberships[0]?.tenantId ?? null;
    });
  }, []);

  const clearSessionState = useCallback(() => {
    setAccessToken(null);
    setUser(null);
    setMemberships([]);
    setActiveTenantId(null);
    disconnectSocket();
  }, []);

  const refreshSession = useCallback(async (): Promise<boolean> => {
    const token = await refreshAccessToken();
    if (!token) {
      clearSessionState();
      return false;
    }

    try {
      const me = await apiFetch<MePayload>('/api/v1/auth/me', { skipRefreshRetry: true });
      setUser(me.user);
      syncMemberships(me.memberships);
      return true;
    } catch {
      clearSessionState();
      return false;
    }
  }, [clearSessionState, syncMemberships]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      await refreshSession();
      if (mounted) {
        setIsLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [refreshSession]);

  const login = useCallback(
    async (input: LoginInput) => {
      const payload = await apiFetch<AuthSessionPayload>('/api/v1/auth/login', {
        method: 'POST',
        body: input,
        skipAuth: true,
        skipRefreshRetry: true,
      });
      setAccessToken(payload.accessToken);
      setUser(payload.user);
      syncMemberships(payload.memberships);
      return { user: payload.user, memberships: payload.memberships };
    },
    [syncMemberships],
  );

  const register = useCallback(
    async (input: RegisterInput) => {
      const payload = await apiFetch<AuthSessionPayload>('/api/v1/auth/register', {
        method: 'POST',
        body: input,
        skipAuth: true,
        skipRefreshRetry: true,
      });
      setAccessToken(payload.accessToken);
      setUser(payload.user);
      syncMemberships(payload.memberships);
      return { user: payload.user, memberships: payload.memberships };
    },
    [syncMemberships],
  );

  const logout = useCallback(async () => {
    try {
      await apiFetch<void>('/api/v1/auth/logout', {
        method: 'POST',
        skipRefreshRetry: true,
      });
    } finally {
      clearSessionState();
    }
  }, [clearSessionState]);

  const logoutAll = useCallback(async () => {
    try {
      await apiFetch<void>('/api/v1/auth/logout-all', {
        method: 'POST',
      });
    } finally {
      clearSessionState();
    }
  }, [clearSessionState]);

  const acceptInvitation = useCallback(
    async (input: AcceptInvitationInput) => {
      const payload = await apiFetch<AcceptInvitationPayload>('/api/v1/auth/invitations/accept', {
        method: 'POST',
        body: input,
        skipRefreshRetry: true,
      });
      if (payload.accessToken) {
        setAccessToken(payload.accessToken);
      }
      setUser(payload.user);
      syncMemberships(payload.memberships);
      setActiveTenantId(payload.membership.tenantId);
      return payload;
    },
    [syncMemberships],
  );

  const joinTenant = useCallback(
    async (tenantSlug: string) => {
      const payload = await apiFetch<JoinTenantPayload>(
        `/api/v1/t/${encodeURIComponent(tenantSlug)}/join`,
        {
          method: 'POST',
        },
      );
      setMemberships((prev) => {
        const exists = prev.some((m) => m.tenantId === payload.membership.tenantId);
        const next = exists
          ? prev.map((m) =>
              m.tenantId === payload.membership.tenantId ? payload.membership : m,
            )
          : [...prev, payload.membership];
        return next;
      });
      setActiveTenantId(payload.membership.tenantId);
      return payload;
    },
    [],
  );

  const activeMembership = useMemo(
    () => memberships.find((m) => m.tenantId === activeTenantId) ?? null,
    [memberships, activeTenantId],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      memberships,
      activeTenantId,
      setActiveTenantId,
      activeMembership,
      isLoading,
      isAuthenticated: Boolean(user),
      login,
      register,
      logout,
      logoutAll,
      refreshSession,
      acceptInvitation,
      joinTenant,
    }),
    [
      user,
      memberships,
      activeTenantId,
      activeMembership,
      isLoading,
      login,
      register,
      logout,
      logoutAll,
      refreshSession,
      acceptInvitation,
      joinTenant,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
