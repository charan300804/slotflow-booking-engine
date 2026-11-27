import { zodResolver } from '@hookform/resolvers/zod';
import { ChevronDown, ChevronUp, LogIn } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { Alert, Button, Input } from '../../components/Ui';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import {
  AuthSplitLayout,
  PasswordInput,
  extractFromPath,
  resolvePostAuthPath,
} from './AuthShared';

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required').max(128),
  tenantSlug: z
    .string()
    .trim()
    .toLowerCase()
    .refine(
      (val) => val === '' || /^[a-z0-9-]{3,50}$/.test(val),
      'Business code must be 3–50 lowercase letters, numbers, or hyphens',
    )
    .optional(),
});

type LoginFormValues = z.infer<typeof loginSchema>;

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [serverError, setServerError] = useState<string | null>(null);
  const [showWorkspaceField, setShowWorkspaceField] = useState(false);

  const fromPath = extractFromPath(location.state);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      email: '',
      password: '',
      tenantSlug: '',
    },
  });

  const onSubmit = async (values: LoginFormValues) => {
    setServerError(null);
    try {
      const result = await login({
        email: values.email,
        password: values.password,
        ...(values.tenantSlug ? { tenantSlug: values.tenantSlug } : {}),
      });

      const target = resolvePostAuthPath({
        fromPath,
        user: result.user,
        memberships: result.memberships,
      });
      navigate(target, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setServerError(err.message);
      } else {
        setServerError('Unable to sign in. Please try again.');
      }
    }
  };

  return (
    <AuthSplitLayout
      eyebrow="Welcome back"
      headline="Pick up right where your schedule left off."
      subheadline="Sign in to manage upcoming appointments, review receipts, or run your studio’s calendar."
    >
      <div className="mx-auto max-w-md">
        <div className="mb-6">
          <div className="flex items-center gap-2 text-[#0F766E]">
            <LogIn className="h-5 w-5" aria-hidden="true" />
            <span className="text-xs font-semibold uppercase tracking-wider">
              Account Sign In
            </span>
          </div>
          <h2 className="mt-1.5 font-display text-2xl font-bold tracking-tight text-slate-900">
            Sign in to SlotFlow
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Enter your email and password to continue.
          </p>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          {serverError ? <Alert variant="error">{serverError}</Alert> : null}

          <Input
            label="Email address"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            error={errors.email?.message}
            {...register('email')}
          />

          <PasswordInput
            label="Password"
            autoComplete="current-password"
            placeholder="Enter your password"
            error={errors.password?.message}
            labelRight={
              <Link
                to="/forgot-password"
                className="text-xs font-medium text-[#0F766E] hover:text-[#115E59] hover:underline"
              >
                Forgot password?
              </Link>
            }
            {...register('password')}
          />

          <div className="pt-1">
            <button
              type="button"
              onClick={() => setShowWorkspaceField((prev) => !prev)}
              aria-expanded={showWorkspaceField}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              {showWorkspaceField ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Signing in for a specific business? (optional)</span>
            </button>

            {showWorkspaceField ? (
              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                <Input
                  label="Business handle"
                  type="text"
                  placeholder="e.g. glow-studio"
                  hint="Optional: connect directly to a business workspace on sign-in."
                  error={errors.tenantSlug?.message}
                  {...register('tenantSlug')}
                />
              </div>
            ) : null}
          </div>

          <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
            Sign in
          </Button>
        </form>

        <div className="mt-6 border-t border-slate-100 pt-5 text-center text-sm text-slate-600">
          New to SlotFlow?{' '}
          <Link
            to="/register"
            state={location.state}
            className="font-semibold text-[#0F766E] hover:text-[#115E59] hover:underline"
          >
            Create an account
          </Link>
        </div>
      </div>
    </AuthSplitLayout>
  );
}
