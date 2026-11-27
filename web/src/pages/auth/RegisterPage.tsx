import { zodResolver } from '@hookform/resolvers/zod';
import {
  Building2,
  CalendarHeart,
  ChevronDown,
  ChevronUp,
  UserPlus,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { Alert, Button, Input, cn } from '../../components/Ui';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import {
  AuthSplitLayout,
  PasswordInput,
  PasswordStrengthChecklist,
  extractFromPath,
  isStrongPassword,
  resolvePostAuthPath,
} from './AuthShared';

const registerSchema = z
  .object({
    fullName: z
      .string()
      .trim()
      .min(2, 'Full name must be at least 2 characters')
      .max(100, 'Full name must be at most 100 characters'),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .email('Enter a valid email address')
      .max(320),
    password: z
      .string()
      .refine(
        (val) => isStrongPassword(val),
        'Password must satisfy all security requirements below',
      ),
    phone: z
      .string()
      .trim()
      .refine(
        (val) => val === '' || /^\+[1-9]\d{6,14}$/.test(val),
        'Phone must include country code (e.g. +14155552671)',
      )
      .optional(),
    tenantSlug: z
      .string()
      .trim()
      .toLowerCase()
      .refine(
        (val) => val === '' || /^[a-z0-9-]{3,50}$/.test(val),
        'Business handle must be 3–50 lowercase letters, numbers, or hyphens',
      )
      .optional(),
  })
  .superRefine((data, ctx) => {
    const atIndex = data.email.indexOf('@');
    if (atIndex > 0) {
      const localPart = data.email.slice(0, atIndex).trim().toLowerCase();
      if (localPart && data.password.trim().toLowerCase() === localPart) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['password'],
          message: 'Password cannot match your email username',
        });
      }
    }
  });

type RegisterFormValues = z.infer<typeof registerSchema>;

export function RegisterPage() {
  const { register: registerUser } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialIntent = searchParams.get('intent') === 'business' ? 'business' : 'customer';
  const [intent, setIntent] = useState<'customer' | 'business'>(initialIntent);
  const [showBusinessHandle, setShowBusinessHandle] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    setIntent(searchParams.get('intent') === 'business' ? 'business' : 'customer');
  }, [searchParams]);

  const fromPath = extractFromPath(location.state);

  const {
    register,
    watch,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<RegisterFormValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      fullName: '',
      email: '',
      password: '',
      phone: '',
      tenantSlug: '',
    },
  });

  const passwordValue = watch('password') ?? '';

  const handleIntentChange = (next: 'customer' | 'business') => {
    setIntent(next);
    const updated = new URLSearchParams(searchParams);
    if (next === 'business') {
      updated.set('intent', 'business');
    } else {
      updated.delete('intent');
    }
    setSearchParams(updated, { replace: true });
  };

  const onSubmit = async (values: RegisterFormValues) => {
    setServerError(null);
    try {
      const result = await registerUser({
        fullName: values.fullName,
        email: values.email,
        password: values.password,
        ...(values.phone ? { phone: values.phone } : {}),
        ...(intent === 'customer' && values.tenantSlug
          ? { tenantSlug: values.tenantSlug }
          : {}),
      });

      const target = resolvePostAuthPath({
        fromPath,
        user: result.user,
        memberships: result.memberships,
        intent,
      });
      navigate(target, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setServerError(err.message);
      } else {
        setServerError('Unable to create account. Please try again.');
      }
    }
  };

  return (
    <AuthSplitLayout
      eyebrow={intent === 'business' ? 'Launch a business' : 'Get started'}
      headline={
        intent === 'business'
          ? 'Open your online booking storefront in minutes.'
          : 'Book appointments with clarity and confidence.'
      }
      subheadline={
        intent === 'business'
          ? 'Create your owner account first, then set up your services, team availability, and Stripe or Razorpay payouts.'
          : 'Create one account to book clinics, coaches, studios, and track all your appointments in one place.'
      }
      highlights={
        intent === 'business'
          ? [
              {
                title: 'Dedicated storefront',
                detail: 'Shareable booking page with your branding, policies, and services.',
              },
              {
                title: 'Team & provider schedules',
                detail: 'Configure weekly hours, breaks, and date overrides per provider.',
              },
              {
                title: 'Built-in checkout',
                detail: 'Accept cards and UPI with automatic payment confirmation.',
              },
            ]
          : undefined
      }
    >
      <div className="mx-auto max-w-md">
        <div className="mb-5">
          <div className="flex items-center gap-2 text-[#0F766E]">
            <UserPlus className="h-5 w-5" aria-hidden="true" />
            <span className="text-xs font-semibold uppercase tracking-wider">
              Create Account
            </span>
          </div>
          <h2 className="mt-1.5 font-display text-2xl font-bold tracking-tight text-slate-900">
            {intent === 'business' ? 'Register as a business owner' : 'Create your SlotFlow account'}
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            {intent === 'business'
              ? 'After creating your account, you’ll go straight to your workspace setup.'
              : 'Sign up once to reserve appointments across any business on SlotFlow.'}
          </p>
        </div>

        <div
          role="group"
          aria-label="Account type"
          className="mb-5 grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-1"
        >
          <button
            type="button"
            aria-pressed={intent === 'customer'}
            onClick={() => handleIntentChange('customer')}
            className={cn(
              'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors',
              intent === 'customer'
                ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200'
                : 'text-slate-600 hover:text-slate-900',
            )}
          >
            <CalendarHeart className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
            <span>Book appointments</span>
          </button>
          <button
            type="button"
            aria-pressed={intent === 'business'}
            onClick={() => handleIntentChange('business')}
            className={cn(
              'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors',
              intent === 'business'
                ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200'
                : 'text-slate-600 hover:text-slate-900',
            )}
          >
            <Building2 className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
            <span>Launch a business</span>
          </button>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          {serverError ? <Alert variant="error">{serverError}</Alert> : null}

          <Input
            label="Full name"
            type="text"
            autoComplete="name"
            placeholder="Jane Doe"
            error={errors.fullName?.message}
            {...register('fullName')}
          />

          <Input
            label="Email address"
            type="email"
            autoComplete="email"
            placeholder="jane@example.com"
            error={errors.email?.message}
            {...register('email')}
          />

          <PasswordInput
            label="Password"
            autoComplete="new-password"
            placeholder="Create a strong password"
            error={errors.password?.message}
            {...register('password')}
          />

          <PasswordStrengthChecklist password={passwordValue} />

          <Input
            label="Phone number (optional)"
            type="tel"
            autoComplete="tel"
            placeholder="+14155552671"
            hint="Include country code for appointment SMS or receipts."
            error={errors.phone?.message}
            {...register('phone')}
          />

          {intent === 'customer' ? (
            <div>
              <button
                type="button"
                onClick={() => setShowBusinessHandle((prev) => !prev)}
                aria-expanded={showBusinessHandle}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                {showBusinessHandle ? (
                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Have a business booking code? (optional)</span>
              </button>

              {showBusinessHandle ? (
                <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                  <Input
                    label="Business handle"
                    type="text"
                    placeholder="e.g. glow-studio"
                    hint="Optional: connect directly to a business you want to book with."
                    error={errors.tenantSlug?.message}
                    {...register('tenantSlug')}
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
            {intent === 'business' ? 'Continue to business setup' : 'Create account'}
          </Button>
        </form>

        <div className="mt-6 border-t border-slate-100 pt-5 text-center text-sm text-slate-600">
          Already have an account?{' '}
          <Link
            to="/login"
            state={location.state}
            className="font-semibold text-[#0F766E] hover:text-[#115E59] hover:underline"
          >
            Sign in
          </Link>
        </div>
      </div>
    </AuthSplitLayout>
  );
}
