import { zodResolver } from '@hookform/resolvers/zod';
import {
  Building2,
  CheckCircle2,
  KeyRound,
  LogOut,
  Mail,
  Phone,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  buttonClassName,
} from '../../components/Ui';
import { ApiError, apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import { formatDateTimeInZone } from '../../lib/format';
import {
  PasswordInput,
  PasswordStrengthChecklist,
  isStrongPassword,
} from './AuthShared';

const changePasswordSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, 'Current password is required')
      .max(128),
    newPassword: z
      .string()
      .refine(
        (val) => isStrongPassword(val),
        'New password must meet all 5 security requirements',
      ),
    confirmPassword: z.string().min(1, 'Please confirm your new password'),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    path: ['confirmPassword'],
    message: 'New passwords do not match',
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    path: ['newPassword'],
    message: 'New password must be different from your current password',
  });

type ChangePasswordFormValues = z.infer<typeof changePasswordSchema>;

export function AccountSecurityPage() {
  const { user, memberships, logoutAll, refreshSession } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();

  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [confirmLogoutAllOpen, setConfirmLogoutAllOpen] = useState(false);
  const [revokingAll, setRevokingAll] = useState(false);

  const localZone =
    typeof Intl !== 'undefined'
      ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      : 'UTC';

  const {
    register,
    watch,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<ChangePasswordFormValues>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: {
      currentPassword: '',
      newPassword: '',
      confirmPassword: '',
    },
  });

  const newPasswordValue = watch('newPassword') ?? '';

  const onChangePassword = async (values: ChangePasswordFormValues) => {
    setPasswordError(null);
    try {
      await apiFetch<{ message: string }>('/api/v1/auth/change-password', {
        method: 'POST',
        body: {
          currentPassword: values.currentPassword,
          newPassword: values.newPassword,
        },
        skipRefreshRetry: true,
      });
      reset();
      toast.success(
        'Password updated. Please sign in again with your new password.',
        'Password changed',
      );
      await refreshSession();
      navigate('/login', { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setPasswordError(err.message);
      } else {
        setPasswordError('Unable to change password right now. Please try again.');
      }
    }
  };

  const handleConfirmLogoutAll = async () => {
    setRevokingAll(true);
    try {
      await logoutAll();
      setConfirmLogoutAllOpen(false);
      toast.info('All active sessions have been signed out.', 'Sessions revoked');
      navigate('/login', { replace: true });
    } catch (err) {
      toast.error(
        err instanceof ApiError ? err.message : 'Could not revoke sessions.',
        'Action failed',
      );
    } finally {
      setRevokingAll(false);
    }
  };

  if (!user) {
    return null;
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div>
          <span className="text-xs font-semibold uppercase tracking-wider text-[#0F766E]">
            Account &amp; Security
          </span>
          <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            Profile, Password &amp; Sessions
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Review your SlotFlow profile, update your password, and manage active device sessions.
          </p>
        </div>
        <Link
          to="/customer"
          className={buttonClassName({ variant: 'secondary', size: 'sm' })}
        >
          Back to My Bookings
        </Link>
      </div>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-5">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <UserCheck className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                  <span>Account Profile</span>
                </CardTitle>
                <Badge variant={user.status === 'ACTIVE' ? 'success' : 'warning'}>
                  {user.status}
                </Badge>
              </div>
              <CardDescription>Verified identity details for your account.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                  Full Name
                </p>
                <p className="mt-0.5 text-sm font-semibold text-slate-900">{user.fullName}</p>
              </div>

              <div className="flex items-start gap-2.5">
                <Mail className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-500">Email</p>
                  <p className="truncate text-sm font-medium text-slate-900">{user.email}</p>
                  <div className="mt-1">
                    {user.emailVerified ? (
                      <Badge variant="success" className="gap-1">
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                        <span>Verified</span>
                      </Badge>
                    ) : (
                      <Badge variant="neutral">Unverified</Badge>
                    )}
                  </div>
                </div>
              </div>

              {user.phone ? (
                <div className="flex items-start gap-2.5">
                  <Phone className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                  <div>
                    <p className="text-xs font-medium text-slate-500">Phone</p>
                    <p className="text-sm font-medium text-slate-900">{user.phone}</p>
                  </div>
                </div>
              ) : null}

              <div className="grid grid-cols-1 gap-3 border-t border-slate-100 pt-3 text-xs text-slate-600">
                <div>
                  <span className="font-medium text-slate-800">Member since: </span>
                  <span>{formatDateTimeInZone(user.createdAt, localZone)}</span>
                </div>
                {user.lastLoginAt ? (
                  <div>
                    <span className="font-medium text-slate-800">Last sign-in: </span>
                    <span>{formatDateTimeInZone(user.lastLoginAt, localZone)}</span>
                  </div>
                ) : null}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Building2 className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                <span>Workspaces ({memberships.length})</span>
              </CardTitle>
              <CardDescription>Businesses you belong to across SlotFlow.</CardDescription>
            </CardHeader>
            <CardContent>
              {memberships.length === 0 ? (
                <p className="text-sm text-slate-600">
                  You haven’t joined any workspaces yet.{' '}
                  <Link to="/discover" className="font-semibold text-[#0F766E] hover:underline">
                    Browse businesses
                  </Link>
                  .
                </p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {memberships.map((m) => (
                    <li
                      key={m.tenantId}
                      className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                    >
                      <div className="min-w-0">
                        <Link
                          to={`/t/${m.tenantSlug}`}
                          className="block truncate text-sm font-medium text-slate-900 hover:text-[#0F766E] hover:underline"
                        >
                          {m.tenantName}
                        </Link>
                        <span className="text-xs text-slate-500">{m.status}</span>
                      </div>
                      <Badge variant={m.role === 'TENANT_ADMIN' ? 'info' : 'neutral'}>
                        {m.role}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6 lg:col-span-7">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <KeyRound className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                <span>Change Password</span>
              </CardTitle>
              <CardDescription>
                Updating your password signs out all active sessions for security.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={handleSubmit(onChangePassword)}
                className="space-y-4"
                noValidate
              >
                {passwordError ? <Alert variant="error">{passwordError}</Alert> : null}

                <PasswordInput
                  label="Current password"
                  autoComplete="current-password"
                  placeholder="Enter your current password"
                  error={errors.currentPassword?.message}
                  {...register('currentPassword')}
                />

                <PasswordInput
                  label="New password"
                  autoComplete="new-password"
                  placeholder="Choose a new password"
                  error={errors.newPassword?.message}
                  {...register('newPassword')}
                />

                <PasswordStrengthChecklist password={newPasswordValue} />

                <PasswordInput
                  label="Confirm new password"
                  autoComplete="new-password"
                  placeholder="Re-enter your new password"
                  error={errors.confirmPassword?.message}
                  {...register('confirmPassword')}
                />

                <div className="flex justify-end pt-1">
                  <Button type="submit" loading={isSubmitting}>
                    <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                    <span>Update Password</span>
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card className="border-rose-200/80">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base text-slate-900">
                <ShieldAlert className="h-4 w-4 text-rose-700" aria-hidden="true" />
                <span>Active Sessions &amp; Devices</span>
              </CardTitle>
              <CardDescription>
                Sign out from every browser and device where your SlotFlow account is currently
                logged in.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
              <div className="space-y-1 text-sm text-slate-600">
                <p className="font-medium text-slate-900">Current session active</p>
                <p className="text-xs text-slate-600">
                  Revoking all devices invalidates refresh tokens and active access tokens across
                  all browsers immediately.
                </p>
              </div>
              <Button
                variant="danger"
                className="shrink-0"
                onClick={() => setConfirmLogoutAllOpen(true)}
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>Log out all devices</span>
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={confirmLogoutAllOpen}
        onClose={() => setConfirmLogoutAllOpen(false)}
        onConfirm={handleConfirmLogoutAll}
        loading={revokingAll}
        variant="danger"
        title="Sign out of all devices?"
        description="This will immediately terminate your current session and every other signed-in browser or device. You will need to sign in again."
        confirmLabel="Revoke all sessions"
      />
    </div>
  );
}
