import { zodResolver } from '@hookform/resolvers/zod';
import { LogIn } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
} from '../../components/Ui';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required').max(128),
  tenantSlug: z
    .string()
    .trim()
    .toLowerCase()
    .refine(
      (val) => val === '' || /^[a-z0-9-]{3,50}$/.test(val),
      'Tenant slug must be 3-50 lowercase letters, numbers, or hyphens',
    )
    .optional(),
});

type LoginFormValues = z.infer<typeof loginSchema>;

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [serverError, setServerError] = useState<string | null>(null);

  const fromPath =
    (location.state as { from?: { pathname?: string } } | null)?.from?.pathname ?? null;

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

      if (fromPath) {
        navigate(fromPath, { replace: true });
        return;
      }

      if (result.user.platformRole === 'PLATFORM_SUPER_ADMIN') {
        navigate('/platform', { replace: true });
        return;
      }

      const primary = result.memberships[0];
      if (primary?.role === 'TENANT_ADMIN') {
        navigate('/admin', { replace: true });
      } else if (primary?.role === 'PROVIDER') {
        navigate('/provider', { replace: true });
      } else if (primary?.role === 'CUSTOMER') {
        navigate('/customer', { replace: true });
      } else {
        navigate('/discover', { replace: true });
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setServerError(err.message);
      } else {
        setServerError('Unable to sign in. Please try again.');
      }
    }
  };

  return (
    <div className="mx-auto max-w-md py-6">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <LogIn className="h-5 w-5 text-blue-700" aria-hidden="true" />
            <CardTitle>Sign in to SlotFlow</CardTitle>
          </div>
          <CardDescription>
            Access your bookings, provider schedule, or business dashboard.
          </CardDescription>
        </CardHeader>
        <CardContent>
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

            <Input
              label="Password"
              type="password"
              autoComplete="current-password"
              placeholder="Enter your password"
              error={errors.password?.message}
              {...register('password')}
            />

            <Input
              label="Workspace slug (optional)"
              type="text"
              placeholder="e.g. glow-studio"
              hint="Optional: auto-join or switch to a specific business workspace."
              error={errors.tenantSlug?.message}
              {...register('tenantSlug')}
            />

            <Button type="submit" className="w-full" loading={isSubmitting}>
              Sign in
            </Button>
          </form>

          <p className="mt-5 text-center text-sm text-slate-600">
            New to SlotFlow?{' '}
            <Link to="/register" className="font-medium text-blue-700 hover:underline">
              Create an account
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
