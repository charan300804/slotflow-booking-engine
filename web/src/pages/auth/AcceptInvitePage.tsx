import { zodResolver } from '@hookform/resolvers/zod';
import { MailCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { Alert, Button, Input } from '../../components/Ui';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import {
  AuthSplitLayout,
  PasswordInput,
  PasswordStrengthChecklist,
  isStrongPassword,
} from './AuthShared';

const acceptInviteSchema = z.object({
  token: z
    .string()
    .trim()
    .min(10, 'Invitation token must be at least 10 characters')
    .max(2048),
  fullName: z
    .string()
    .trim()
    .refine(
      (val) => val === '' || (val.length >= 2 && val.length <= 100),
      'Full name must be 2–100 characters',
    )
    .optional(),
  password: z
    .string()
    .refine(
      (val) => val === '' || isStrongPassword(val),
      'New password must meet all 5 security requirements',
    )
    .optional(),
});

type AcceptInviteFormValues = z.infer<typeof acceptInviteSchema>;

export function AcceptInvitePage() {
  const { acceptInvitation, isAuthenticated, user } = useAuth();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const redirectTimerRef = useRef<number | null>(null);

  const initialToken = searchParams.get('token') ?? '';

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current !== null) {
        window.clearTimeout(redirectTimerRef.current);
      }
    };
  }, []);

  const {
    register,
    watch,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<AcceptInviteFormValues>({
    resolver: zodResolver(acceptInviteSchema),
    defaultValues: {
      token: initialToken,
      fullName: '',
      password: '',
    },
  });

  const passwordValue = watch('password') ?? '';

  const onSubmit = async (values: AcceptInviteFormValues) => {
    setServerError(null);
    setSuccessMessage(null);
    if (redirectTimerRef.current !== null) {
      window.clearTimeout(redirectTimerRef.current);
      redirectTimerRef.current = null;
    }

    try {
      const result = await acceptInvitation({
        token: values.token,
        ...(values.fullName ? { fullName: values.fullName } : {}),
        ...(values.password ? { password: values.password } : {}),
      });

      setSuccessMessage(
        `Joined ${result.membership.tenantName} as ${result.membership.role}. Redirecting to your workspace...`,
      );

      redirectTimerRef.current = window.setTimeout(() => {
        if (result.membership.role === 'TENANT_ADMIN') {
          navigate('/admin', { replace: true });
        } else if (result.membership.role === 'PROVIDER') {
          navigate('/provider', { replace: true });
        } else {
          navigate('/customer', { replace: true });
        }
      }, 650);
    } catch (err) {
      if (err instanceof ApiError) {
        setServerError(err.message);
      } else {
        setServerError('Unable to accept invitation. Please verify your invitation link or token.');
      }
    }
  };

  return (
    <AuthSplitLayout
      eyebrow="Team Onboarding"
      headline="Join your team’s workspace on SlotFlow."
      subheadline="Accept your invitation to access provider schedules, client bookings, and operational tools."
      highlights={[
        {
          title: 'Role-scoped access',
          detail: 'You get immediate access to the exact permissions assigned by your admin.',
        },
        {
          title: 'Personal schedule view',
          detail: 'Providers can manage working hours, breaks, and upcoming sessions.',
        },
        {
          title: 'Single SlotFlow account',
          detail: 'Use your existing email or set a new password in seconds.',
        },
      ]}
    >
      <div className="mx-auto max-w-md">
        <div className="mb-6">
          <div className="flex items-center gap-2 text-[#0F766E]">
            <MailCheck className="h-5 w-5" aria-hidden="true" />
            <span className="text-xs font-semibold uppercase tracking-wider">
              Workspace Invitation
            </span>
          </div>
          <h2 className="mt-1.5 font-display text-2xl font-bold tracking-tight text-slate-900">
            Accept your invitation
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            {isAuthenticated && user
              ? `Signed in as ${user.email}. Confirm your invitation token below.`
              : 'Confirm your invitation token and complete your profile if you are new.'}
          </p>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          {serverError ? <Alert variant="error">{serverError}</Alert> : null}
          {successMessage ? <Alert variant="success">{successMessage}</Alert> : null}

          <Input
            label="Invitation token"
            type="text"
            placeholder="Paste your invitation token"
            error={errors.token?.message}
            {...register('token')}
          />

          {!isAuthenticated ? (
            <>
              <Input
                label="Full name (for new accounts)"
                type="text"
                autoComplete="name"
                placeholder="Jane Doe"
                hint="Leave blank if you already have a SlotFlow account."
                error={errors.fullName?.message}
                {...register('fullName')}
              />

              <PasswordInput
                label="Create password (for new accounts)"
                autoComplete="new-password"
                placeholder="At least 12 characters"
                hint="Leave blank if you already signed up with this email."
                error={errors.password?.message}
                {...register('password')}
              />

              {passwordValue.length > 0 ? (
                <PasswordStrengthChecklist password={passwordValue} />
              ) : null}
            </>
          ) : null}

          <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
            Accept invitation
          </Button>
        </form>

        {!isAuthenticated ? (
          <div className="mt-6 border-t border-slate-100 pt-5 text-center text-sm text-slate-600">
            Already have an account?{' '}
            <Link
              to="/login"
              className="font-semibold text-[#0F766E] hover:text-[#115E59] hover:underline"
            >
              Sign in first
            </Link>
          </div>
        ) : null}
      </div>
    </AuthSplitLayout>
  );
}
