import { zodResolver } from '@hookform/resolvers/zod';
import { MailCheck } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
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
      'Full name must be 2-100 characters',
    )
    .optional(),
  password: z
    .string()
    .refine(
      (val) =>
        val === '' ||
        (val.length >= 12 &&
          val.length <= 128 &&
          val === val.trim() &&
          /[a-z]/.test(val) &&
          /[A-Z]/.test(val) &&
          /\d/.test(val) &&
          /[^A-Za-z0-9\s]/.test(val)),
      'New password must be 12+ chars with uppercase, lowercase, number, and special character',
    )
    .optional(),
});

type AcceptInviteFormValues = z.infer<typeof acceptInviteSchema>;

export function AcceptInvitePage() {
  const { acceptInvitation, isAuthenticated } = useAuth();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const initialToken = searchParams.get('token') ?? '';

  const {
    register,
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

  const onSubmit = async (values: AcceptInviteFormValues) => {
    setServerError(null);
    setSuccessMessage(null);
    try {
      const result = await acceptInvitation({
        token: values.token,
        ...(values.fullName ? { fullName: values.fullName } : {}),
        ...(values.password ? { password: values.password } : {}),
      });

      setSuccessMessage(
        `Joined ${result.membership.tenantName} as ${result.membership.role}. Redirecting...`,
      );

      setTimeout(() => {
        if (result.membership.role === 'TENANT_ADMIN') {
          navigate('/admin', { replace: true });
        } else if (result.membership.role === 'PROVIDER') {
          navigate('/provider', { replace: true });
        } else {
          navigate('/customer', { replace: true });
        }
      }, 600);
    } catch (err) {
      if (err instanceof ApiError) {
        setServerError(err.message);
      } else {
        setServerError('Unable to accept invitation. Please verify your token.');
      }
    }
  };

  return (
    <div className="mx-auto max-w-md py-6">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <MailCheck className="h-5 w-5 text-blue-700" aria-hidden="true" />
            <CardTitle>Accept workspace invitation</CardTitle>
          </div>
          <CardDescription>
            {isAuthenticated
              ? 'Confirm your invitation token to join the workspace.'
              : 'Enter your invitation token and set your account details if you are new.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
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
                  error={errors.fullName?.message}
                  {...register('fullName')}
                />

                <Input
                  label="Password (for new accounts)"
                  type="password"
                  autoComplete="new-password"
                  placeholder="At least 12 characters"
                  hint="Leave blank if you already have a SlotFlow account."
                  error={errors.password?.message}
                  {...register('password')}
                />
              </>
            ) : null}

            <Button type="submit" className="w-full" loading={isSubmitting}>
              Accept invitation
            </Button>
          </form>

          {!isAuthenticated ? (
            <p className="mt-5 text-center text-sm text-slate-600">
              Already signed up?{' '}
              <Link to="/login" className="font-medium text-blue-700 hover:underline">
                Sign in first
              </Link>
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
