import { zodResolver } from '@hookform/resolvers/zod';
import { UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';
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

const registerSchema = z
  .object({
    fullName: z
      .string()
      .trim()
      .min(2, 'Full name must be at least 2 characters')
      .max(100, 'Full name must be at most 100 characters'),
    email: z.string().trim().toLowerCase().email('Enter a valid email address').max(320),
    password: z
      .string()
      .min(12, 'Password must be at least 12 characters long')
      .max(128, 'Password must be at most 128 characters long')
      .refine((val) => val === val.trim(), 'Password cannot have leading or trailing spaces')
      .refine((val) => /[a-z]/.test(val), 'Include at least one lowercase letter')
      .refine((val) => /[A-Z]/.test(val), 'Include at least one uppercase letter')
      .refine((val) => /\d/.test(val), 'Include at least one digit')
      .refine((val) => /[^A-Za-z0-9\s]/.test(val), 'Include at least one special character'),
    phone: z
      .string()
      .trim()
      .refine(
        (val) => val === '' || /^\+[1-9]\d{6,14}$/.test(val),
        'Phone must be in E.164 format (e.g. +14155552671)',
      )
      .optional(),
    tenantSlug: z
      .string()
      .trim()
      .toLowerCase()
      .refine(
        (val) => val === '' || /^[a-z0-9-]{3,50}$/.test(val),
        'Tenant slug must be 3-50 lowercase letters, numbers, or hyphens',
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
  const [serverError, setServerError] = useState<string | null>(null);

  const {
    register,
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

  const onSubmit = async (values: RegisterFormValues) => {
    setServerError(null);
    try {
      const result = await registerUser({
        fullName: values.fullName,
        email: values.email,
        password: values.password,
        ...(values.phone ? { phone: values.phone } : {}),
        ...(values.tenantSlug ? { tenantSlug: values.tenantSlug } : {}),
      });

      if (result.memberships.length > 0) {
        navigate('/customer', { replace: true });
      } else {
        navigate('/discover', { replace: true });
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setServerError(err.message);
      } else {
        setServerError('Unable to create account. Please try again.');
      }
    }
  };

  return (
    <div className="mx-auto max-w-md py-6">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <UserPlus className="h-5 w-5 text-blue-700" aria-hidden="true" />
            <CardTitle>Create your SlotFlow account</CardTitle>
          </div>
          <CardDescription>
            Book appointments across businesses or launch your own booking workspace.
          </CardDescription>
        </CardHeader>
        <CardContent>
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

            <Input
              label="Password"
              type="password"
              autoComplete="new-password"
              placeholder="At least 12 characters"
              hint="Must include uppercase, lowercase, number, and special character."
              error={errors.password?.message}
              {...register('password')}
            />

            <Input
              label="Phone (optional)"
              type="tel"
              autoComplete="tel"
              placeholder="+14155552671"
              hint="Optional E.164 format with country code."
              error={errors.phone?.message}
              {...register('phone')}
            />

            <Input
              label="Business slug (optional)"
              type="text"
              placeholder="e.g. glow-studio"
              hint="Optional: immediately join a business as a customer."
              error={errors.tenantSlug?.message}
              {...register('tenantSlug')}
            />

            <Button type="submit" className="w-full" loading={isSubmitting}>
              Create account
            </Button>
          </form>

          <p className="mt-5 text-center text-sm text-slate-600">
            Already have an account?{' '}
            <Link to="/login" className="font-medium text-blue-700 hover:underline">
              Sign in
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
