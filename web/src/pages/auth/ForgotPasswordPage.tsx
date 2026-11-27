import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, KeyRound, MailCheck } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link } from 'react-router-dom';
import { z } from 'zod';
import { Alert, Button, Input, buttonClassName } from '../../components/Ui';
import { ApiError, apiFetch } from '../../lib/api';
import { AuthSplitLayout } from './AuthShared';

const forgotPasswordSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email('Enter a valid email address')
    .max(320),
});

type ForgotPasswordFormValues = z.infer<typeof forgotPasswordSchema>;

export function ForgotPasswordPage() {
  const [serverError, setServerError] = useState<string | null>(null);
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ForgotPasswordFormValues>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: {
      email: '',
    },
  });

  const onSubmit = async (values: ForgotPasswordFormValues) => {
    setServerError(null);
    try {
      await apiFetch<{ message: string }>('/api/v1/auth/forgot-password', {
        method: 'POST',
        body: { email: values.email },
        skipAuth: true,
        skipRefreshRetry: true,
      });
      setSubmittedEmail(values.email);
    } catch (err) {
      if (err instanceof ApiError) {
        setServerError(err.message);
      } else {
        setServerError('Unable to send reset instructions. Please try again.');
      }
    }
  };

  return (
    <AuthSplitLayout
      eyebrow="Account Recovery"
      headline="Reset your password safely."
      subheadline="We’ll email you a single-use reset link so you can regain access without losing your bookings or workspaces."
    >
      <div className="mx-auto max-w-md">
        <div className="mb-6">
          <Link
            to="/login"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to sign in</span>
          </Link>

          <div className="mt-4 flex items-center gap-2 text-[#0F766E]">
            <KeyRound className="h-5 w-5" aria-hidden="true" />
            <span className="text-xs font-semibold uppercase tracking-wider">
              Password Reset
            </span>
          </div>
          <h2 className="mt-1.5 font-display text-2xl font-bold tracking-tight text-slate-900">
            Forgot your password?
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Enter the email associated with your account and we’ll send you a reset link.
          </p>
        </div>

        {submittedEmail ? (
          <div className="space-y-5">
            <Alert variant="success" title="Check your inbox">
              <div className="space-y-1">
                <p>
                  If an account exists for <strong>{submittedEmail}</strong>, we’ve sent a
                  password reset link.
                </p>
                <p className="text-xs text-emerald-900">
                  For security, reset links expire quickly and can only be used once.
                </p>
              </div>
            </Alert>

            <div className="flex flex-col gap-2.5 sm:flex-row">
              <Link
                to="/login"
                className={buttonClassName({
                  variant: 'primary',
                  size: 'md',
                  className: 'flex-1',
                })}
              >
                <MailCheck className="h-4 w-4" aria-hidden="true" />
                <span>Return to Sign In</span>
              </Link>
              <Button
                variant="secondary"
                size="md"
                onClick={() => setSubmittedEmail(null)}
              >
                Try another email
              </Button>
            </div>
          </div>
        ) : (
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

            <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
              Send reset link
            </Button>
          </form>
        )}
      </div>
    </AuthSplitLayout>
  );
}
