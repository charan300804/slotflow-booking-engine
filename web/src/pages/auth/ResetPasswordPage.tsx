import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, CheckCircle2, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { Alert, Button, Input, buttonClassName } from '../../components/Ui';
import { ApiError, apiFetch } from '../../lib/api';
import {
  AuthSplitLayout,
  PasswordInput,
  PasswordStrengthChecklist,
  isStrongPassword,
} from './AuthShared';

const resetPasswordSchema = z
  .object({
    token: z
      .string()
      .trim()
      .min(10, 'A valid reset token is required')
      .max(2048),
    newPassword: z
      .string()
      .refine(
        (val) => isStrongPassword(val),
        'Password must satisfy all security requirements below',
      ),
    confirmPassword: z.string().min(1, 'Please confirm your new password'),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });

type ResetPasswordFormValues = z.infer<typeof resetPasswordSchema>;

export function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const initialToken = searchParams.get('token') ?? '';

  const [serverError, setServerError] = useState<string | null>(null);
  const [completed, setCompleted] = useState(false);

  const {
    register,
    watch,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ResetPasswordFormValues>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: {
      token: initialToken,
      newPassword: '',
      confirmPassword: '',
    },
  });

  const newPasswordValue = watch('newPassword') ?? '';

  const onSubmit = async (values: ResetPasswordFormValues) => {
    setServerError(null);
    try {
      await apiFetch<{ message: string }>('/api/v1/auth/reset-password', {
        method: 'POST',
        body: {
          token: values.token,
          newPassword: values.newPassword,
        },
        skipAuth: true,
        skipRefreshRetry: true,
      });
      setCompleted(true);
    } catch (err) {
      if (err instanceof ApiError) {
        setServerError(err.message);
      } else {
        setServerError('Unable to reset password. Your link may have expired.');
      }
    }
  };

  return (
    <AuthSplitLayout
      eyebrow="Account Security"
      headline="Choose a strong new password."
      subheadline="Once your password is updated, all existing sessions on other devices are automatically signed out."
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
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            <span className="text-xs font-semibold uppercase tracking-wider">
              Set New Password
            </span>
          </div>
          <h2 className="mt-1.5 font-display text-2xl font-bold tracking-tight text-slate-900">
            Reset your password
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Create a new password that meets all security rules below.
          </p>
        </div>

        {completed ? (
          <div className="space-y-5">
            <Alert variant="success" title="Password updated">
              Your password has been reset and previous sessions have been revoked. You can now
              sign in with your new password.
            </Alert>
            <Link
              to="/login"
              className={buttonClassName({
                variant: 'primary',
                size: 'lg',
                className: 'w-full',
              })}
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              <span>Sign in with new password</span>
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
            {serverError ? <Alert variant="error">{serverError}</Alert> : null}

            {!initialToken ? (
              <Alert variant="warning" title="Reset token required">
                Open the link from your password reset email or paste the reset token below.
              </Alert>
            ) : null}

            {!initialToken ? (
              <Input
                label="Reset token"
                type="text"
                placeholder="Paste the token from your reset email"
                error={errors.token?.message}
                {...register('token')}
              />
            ) : (
              <input type="hidden" {...register('token')} />
            )}

            <PasswordInput
              label="New password"
              autoComplete="new-password"
              placeholder="At least 12 characters"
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

            <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
              Reset password
            </Button>
          </form>
        )}
      </div>
    </AuthSplitLayout>
  );
}
