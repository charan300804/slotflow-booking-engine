import {
  CalendarCheck,
  Check,
  Circle,
  Clock,
  Eye,
  EyeOff,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import {
  forwardRef,
  useId,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { cn } from '../../components/Ui';
import type { UserMembershipSummary, UserSummary } from '../../lib/auth-context';

export interface PasswordRuleResult {
  id: string;
  label: string;
  passed: boolean;
}

export function evaluatePasswordRules(password: string): PasswordRuleResult[] {
  return [
    {
      id: 'length',
      label: '12–128 characters (no leading/trailing spaces)',
      passed:
        password.length >= 12 &&
        password.length <= 128 &&
        password === password.trim(),
    },
    {
      id: 'lowercase',
      label: 'One lowercase letter (a–z)',
      passed: /[a-z]/.test(password),
    },
    {
      id: 'uppercase',
      label: 'One uppercase letter (A–Z)',
      passed: /[A-Z]/.test(password),
    },
    {
      id: 'digit',
      label: 'One number (0–9)',
      passed: /\d/.test(password),
    },
    {
      id: 'special',
      label: 'One special character (!@#$%...)',
      passed: /[^A-Za-z0-9\s]/.test(password),
    },
  ];
}

export function isStrongPassword(password: string): boolean {
  return evaluatePasswordRules(password).every((rule) => rule.passed);
}

export interface PasswordInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: string;
  error?: string;
  hint?: string;
  labelRight?: ReactNode;
}

export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(
  ({ label, error, hint, labelRight, id, className, ...props }, ref) => {
    const [visible, setVisible] = useState(false);
    const generatedId = useId();
    const inputId = id ?? generatedId;
    const errorId = `${inputId}-error`;
    const hintId = `${inputId}-hint`;

    return (
      <div className="w-full">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <label
            htmlFor={inputId}
            className="block text-sm font-medium text-slate-800"
          >
            {label}
          </label>
          {labelRight}
        </div>
        <div className="relative">
          <input
            ref={ref}
            id={inputId}
            type={visible ? 'text' : 'password'}
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={error ? errorId : hint ? hintId : undefined}
            className={cn(
              'block w-full rounded-lg border bg-white py-2 pl-3 pr-10 text-sm text-slate-900 placeholder:text-slate-500 transition-colors focus:outline-none focus:ring-2',
              error
                ? 'border-rose-500 focus:border-rose-600 focus:ring-rose-200'
                : 'border-slate-300 focus:border-[#0F766E] focus:ring-teal-600/20',
              'disabled:bg-slate-100 disabled:text-slate-600',
              className,
            )}
            {...props}
          />
          <button
            type="button"
            onClick={() => setVisible((prev) => !prev)}
            aria-label={visible ? 'Hide password' : 'Show password'}
            aria-pressed={visible}
            className="absolute right-2 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E]"
          >
            {visible ? (
              <EyeOff className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Eye className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>
        {error ? (
          <p id={errorId} className="mt-1.5 text-xs font-medium text-rose-700">
            {error}
          </p>
        ) : hint ? (
          <p id={hintId} className="mt-1.5 text-xs text-slate-600">
            {hint}
          </p>
        ) : null}
      </div>
    );
  },
);
PasswordInput.displayName = 'PasswordInput';

export function PasswordStrengthChecklist({ password }: { password: string }) {
  const rules = evaluatePasswordRules(password);
  const passedCount = rules.filter((r) => r.passed).length;
  const percent = Math.round((passedCount / rules.length) * 100);

  return (
    <div
      className="rounded-lg border border-slate-200 bg-slate-50/90 p-3.5"
      aria-live="polite"
    >
      <div className="mb-2 flex items-center justify-between text-xs">
        <span className="font-medium text-slate-800">Password requirements</span>
        <span className="tabular-nums font-semibold text-slate-700">
          {passedCount}/{rules.length} met
        </span>
      </div>

      <div
        className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-200"
        aria-hidden="true"
      >
        <div
          className={cn(
            'h-full transition-all duration-200',
            passedCount === rules.length
              ? 'bg-emerald-600'
              : passedCount >= 3
                ? 'bg-amber-600'
                : 'bg-slate-400',
          )}
          style={{ width: `${percent}%` }}
        />
      </div>

      <ul className="space-y-1.5">
        {rules.map((rule) => (
          <li
            key={rule.id}
            className={cn(
              'flex items-center gap-2 text-xs transition-colors',
              rule.passed ? 'font-medium text-emerald-800' : 'text-slate-600',
            )}
          >
            {rule.passed ? (
              <Check
                className="h-3.5 w-3.5 shrink-0 text-emerald-700"
                aria-hidden="true"
              />
            ) : (
              <Circle
                className="h-3.5 w-3.5 shrink-0 text-slate-400"
                aria-hidden="true"
              />
            )}
            <span>{rule.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface AuthSplitLayoutProps {
  eyebrow: string;
  headline: string;
  subheadline: string;
  highlights?: Array<{ title: string; detail: string }>;
  children: ReactNode;
}

const DEFAULT_HIGHLIGHTS = [
  {
    title: 'Instant slot holds',
    detail: 'Selected appointment times are reserved while you check out.',
  },
  {
    title: 'Local timezone clarity',
    detail: 'Every booking is displayed clearly in the provider’s local schedule.',
  },
  {
    title: 'Trusted payment flow',
    detail: 'Pay securely with Stripe or Razorpay with instant confirmation.',
  },
];

export function AuthSplitLayout({
  eyebrow,
  headline,
  subheadline,
  highlights = DEFAULT_HIGHLIGHTS,
  children,
}: AuthSplitLayoutProps) {
  return (
    <div className="mx-auto max-w-5xl py-4 sm:py-8">
      <div className="grid overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:grid-cols-12">
        <aside className="flex flex-col justify-between bg-slate-900 p-6 text-white sm:p-10 lg:col-span-5">
          <div className="space-y-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-teal-400/30 bg-teal-950/60 px-3 py-1 text-xs font-medium text-teal-200">
              <CalendarCheck className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
              <span>{eyebrow}</span>
            </div>

            <div className="space-y-3">
              <h1 className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
                {headline}
              </h1>
              <p className="text-sm leading-relaxed text-slate-300">
                {subheadline}
              </p>
            </div>

            <div className="space-y-4 border-t border-slate-800 pt-6">
              {highlights.map((item, idx) => {
                const Icon = idx === 0 ? Clock : idx === 1 ? ShieldCheck : Lock;
                return (
                  <div key={item.title} className="flex items-start gap-3">
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-800 text-teal-300">
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div>
                      <p className="text-sm font-semibold text-white">{item.title}</p>
                      <p className="mt-0.5 text-xs leading-relaxed text-slate-300">
                        {item.detail}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <p className="mt-8 border-t border-slate-800 pt-5 text-xs text-slate-400">
            SlotFlow Scheduling &amp; Payments
          </p>
        </aside>

        <div className="p-6 sm:p-10 lg:col-span-7">{children}</div>
      </div>
    </div>
  );
}

export interface RouterFromState {
  from?:
    | string
    | {
        pathname?: string;
        search?: string;
        hash?: string;
      };
}

export function extractFromPath(state: unknown): string | null {
  if (!state || typeof state !== 'object') {
    return null;
  }
  const from = (state as RouterFromState).from;
  if (!from) {
    return null;
  }
  if (typeof from === 'string') {
    return from.startsWith('/') ? from : null;
  }
  if (from.pathname && from.pathname.startsWith('/')) {
    return `${from.pathname}${from.search ?? ''}${from.hash ?? ''}`;
  }
  return null;
}

export function resolvePostAuthPath(params: {
  fromPath: string | null;
  user: UserSummary;
  memberships: UserMembershipSummary[];
  intent?: string | null;
}): string {
  if (params.intent === 'business') {
    return '/admin';
  }
  if (params.fromPath) {
    return params.fromPath;
  }
  if (params.user.platformRole === 'PLATFORM_SUPER_ADMIN') {
    return '/platform';
  }
  const primary = params.memberships[0];
  if (primary?.role === 'TENANT_ADMIN') {
    return '/admin';
  }
  if (primary?.role === 'PROVIDER') {
    return '/provider';
  }
  if (primary?.role === 'CUSTOMER') {
    return '/customer';
  }
  return '/discover';
}
