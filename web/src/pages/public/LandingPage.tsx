import {
  ArrowRight,
  Building2,
  Calendar,
  CalendarCheck,
  CheckCircle2,
  Clock,
  Compass,
  CreditCard,
  Globe2,
  Lock,
  ShieldCheck,
  Sparkles,
  Timer,
} from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Card, CardContent, buttonClassName, cn } from '../../components/Ui';
import { useAuth } from '../../lib/auth-context';

interface PreviewDay {
  id: string;
  label: string;
  dateLabel: string;
  slots: string[];
}

const PREVIEW_SERVICES = [
  {
    id: 'consult',
    name: 'Initial Consultation',
    provider: 'Dr. Elena Rostova',
    duration: '45 min',
    price: '$120.00',
  },
  {
    id: 'coaching',
    name: '1:1 Strategy Session',
    provider: 'Marcus Vance',
    duration: '60 min',
    price: '$165.00',
  },
];

const PREVIEW_DAYS: PreviewDay[] = [
  {
    id: 'fri',
    label: 'Today',
    dateLabel: 'Fri, Nov 27',
    slots: ['9:00 AM', '10:30 AM', '1:15 PM', '3:45 PM'],
  },
  {
    id: 'sat',
    label: 'Tomorrow',
    dateLabel: 'Sat, Nov 28',
    slots: ['9:30 AM', '11:00 AM', '2:00 PM'],
  },
  {
    id: 'mon',
    label: 'Mon',
    dateLabel: 'Mon, Nov 30',
    slots: ['8:45 AM', '10:15 AM', '1:30 PM', '4:15 PM'],
  },
];

const VALUE_PILLARS = [
  {
    icon: Lock,
    title: 'Protected Slot Holds',
    description:
      'Selected appointment times are temporarily reserved during checkout so another guest never books your slot mid-payment.',
  },
  {
    icon: Globe2,
    title: 'Timezone-True Calendars',
    description:
      'Every available slot is presented cleanly in the provider’s local schedule with clear day-part grouping.',
  },
  {
    icon: CreditCard,
    title: 'Stripe & Razorpay Ready',
    description:
      'Accept major cards, Apple Pay, and UPI with instant booking confirmation and transparent refund policies.',
  },
  {
    icon: Building2,
    title: 'Branded Business Storefronts',
    description:
      'Each clinic, studio, or mentor gets a dedicated booking page, service catalog, and team schedule dashboard.',
  },
];

function InteractiveSchedulePreview() {
  const [selectedServiceIdx, setSelectedServiceIdx] = useState(0);
  const [selectedDayId, setSelectedDayId] = useState(PREVIEW_DAYS[0]!.id);
  const [selectedSlot, setSelectedSlot] = useState('10:30 AM');
  const [previewConfirmed, setPreviewConfirmed] = useState(false);

  const activeService = PREVIEW_SERVICES[selectedServiceIdx] ?? PREVIEW_SERVICES[0]!;
  const activeDay = PREVIEW_DAYS.find((d) => d.id === selectedDayId) ?? PREVIEW_DAYS[0]!;

  const handleSelectDay = (day: PreviewDay) => {
    setSelectedDayId(day.id);
    setSelectedSlot(day.slots[0] ?? '9:00 AM');
    setPreviewConfirmed(false);
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-lg sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#0F766E] text-sm font-bold text-white">
            VW
          </div>
          <div>
            <p className="font-display text-sm font-semibold text-slate-900">
              Verve Wellness Studio
            </p>
            <p className="text-xs text-slate-600">New York · America/New_York</p>
          </div>
        </div>
        <Badge variant="info" className="gap-1">
          <Sparkles className="h-3 w-3" aria-hidden="true" />
          <span>Live Preview</span>
        </Badge>
      </div>

      <div className="mt-4 space-y-4">
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="Sample services">
          {PREVIEW_SERVICES.map((svc, idx) => {
            const active = idx === selectedServiceIdx;
            return (
              <button
                key={svc.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setSelectedServiceIdx(idx);
                  setPreviewConfirmed(false);
                }}
                className={cn(
                  'rounded-xl border p-3 text-left transition-colors',
                  active
                    ? 'border-[#0F766E] bg-teal-50/60'
                    : 'border-slate-200 bg-white hover:border-slate-300',
                )}
              >
                <p className="truncate text-xs font-semibold text-slate-900">{svc.name}</p>
                <p className="mt-0.5 truncate text-[11px] text-slate-600">
                  {svc.provider}
                </p>
                <p className="mt-1.5 tabular-nums text-xs font-bold text-[#0F766E]">
                  {svc.duration} · {svc.price}
                </p>
              </button>
            );
          })}
        </div>

        <div>
          <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-slate-700">
            <Calendar className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
            <span>Choose a day</span>
          </p>
          <div className="grid grid-cols-3 gap-2">
            {PREVIEW_DAYS.map((day) => {
              const active = day.id === activeDay.id;
              return (
                <button
                  key={day.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSelectDay(day)}
                  className={cn(
                    'rounded-lg border px-2.5 py-2 text-center transition-colors',
                    active
                      ? 'border-[#0F766E] bg-[#0F766E] text-white'
                      : 'border-slate-200 bg-slate-50/70 text-slate-800 hover:border-slate-300',
                  )}
                >
                  <span className="block text-[11px] font-medium opacity-90">{day.label}</span>
                  <span className="block text-xs font-semibold">{day.dateLabel}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-slate-700">
            <Clock className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
            <span>Available times</span>
          </p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {activeDay.slots.map((slot) => {
              const active = slot === selectedSlot;
              return (
                <button
                  key={slot}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setSelectedSlot(slot);
                    setPreviewConfirmed(false);
                  }}
                  className={cn(
                    'tabular-nums rounded-lg border px-2.5 py-2 text-center text-xs font-semibold transition-colors',
                    active
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-800 hover:border-[#0F766E] hover:bg-teal-50/40',
                  )}
                >
                  {slot}
                </button>
              );
            })}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
          {previewConfirmed ? (
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <CheckCircle2
                  className="h-5 w-5 shrink-0 text-emerald-700"
                  aria-hidden="true"
                />
                <div>
                  <p className="text-xs font-semibold text-slate-900">
                    Confirmed: {activeDay.dateLabel} at {selectedSlot}
                  </p>
                  <p className="text-[11px] text-slate-600">
                    {activeService.name} with {activeService.provider}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewConfirmed(false)}
                className="text-xs font-semibold text-[#0F766E] hover:underline"
              >
                Reset
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-0.5">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-900">
                  <Timer className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
                  <span className="tabular-nums">10:00 hold ready</span>
                </div>
                <p className="text-xs text-slate-700">
                  {activeDay.dateLabel} · <strong className="tabular-nums">{selectedSlot}</strong>{' '}
                  ({activeService.price})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewConfirmed(true)}
                className={buttonClassName({ variant: 'primary', size: 'sm' })}
              >
                Preview Instant Hold
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function LandingPage() {
  const { isAuthenticated } = useAuth();

  return (
    <div className="space-y-16 py-2 sm:py-6">
      {/* Precision Scheduling Hero */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white px-5 py-10 shadow-xs sm:px-10 sm:py-14">
        <div className="grid items-center gap-10 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-xs font-semibold text-[#0F766E]">
              <CalendarCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Precision Booking &amp; Checkout</span>
            </div>

            <h1 className="font-display text-3xl font-extrabold tracking-tight text-slate-900 sm:text-5xl sm:leading-[1.1]">
              Book appointments in seconds. Never double-book a slot.
            </h1>

            <p className="max-w-xl text-base leading-relaxed text-slate-600 sm:text-lg">
              Discover trusted clinics, coaches, mentors, and wellness studios—or launch your own
              online booking storefront with live availability holds and seamless card or UPI
              checkout.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                to="/discover"
                className={buttonClassName({ variant: 'primary', size: 'lg' })}
              >
                <Compass className="h-4 w-4" aria-hidden="true" />
                <span>Book an Appointment</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>

              <Link
                to={isAuthenticated ? '/admin' : '/register?intent=business'}
                className={buttonClassName({ variant: 'secondary', size: 'lg' })}
              >
                <Building2 className="h-4 w-4" aria-hidden="true" />
                <span>Launch a Business</span>
              </Link>
            </div>

            <dl className="grid grid-cols-3 gap-4 border-t border-slate-100 pt-6">
              <div>
                <dt className="text-xs font-medium text-slate-600">Hold Protection</dt>
                <dd className="mt-0.5 font-display text-lg font-bold text-slate-900">
                  Zero overlap
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-600">Scheduling</dt>
                <dd className="mt-0.5 font-display text-lg font-bold text-slate-900">
                  Live sync
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-600">Checkout</dt>
                <dd className="mt-0.5 font-display text-lg font-bold text-slate-900">
                  Stripe &amp; UPI
                </dd>
              </div>
            </dl>
          </div>

          <div className="lg:col-span-6">
            <InteractiveSchedulePreview />
          </div>
        </div>
      </section>

      {/* Feature Pillars */}
      <section aria-labelledby="platform-features-heading" className="space-y-6">
        <div className="mx-auto max-w-2xl text-center">
          <h2
            id="platform-features-heading"
            className="font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl"
          >
            Built for effortless bookings and calm operations
          </h2>
          <p className="mt-2 text-sm text-slate-600 sm:text-base">
            From first discovery to confirmed checkout and rescheduling, every step stays clear and
            predictable.
          </p>
        </div>

        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {VALUE_PILLARS.map((feature) => {
            const Icon = feature.icon;
            return (
              <Card key={feature.title} className="h-full">
                <CardContent className="flex h-full flex-col gap-3 p-6">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-50 text-[#0F766E]">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <h3 className="font-display text-base font-semibold text-slate-900">
                    {feature.title}
                  </h3>
                  <p className="text-sm leading-relaxed text-slate-600">
                    {feature.description}
                  </p>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </section>

      {/* Bottom Dark CTA Banner */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900 px-6 py-10 text-white sm:px-10 sm:py-12">
        <div className="flex flex-col items-start justify-between gap-6 md:flex-row md:items-center">
          <div className="max-w-xl space-y-2">
            <div className="inline-flex items-center gap-2 text-sm font-medium text-teal-300">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>Ready to book or host your services?</span>
            </div>
            <h2 className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
              Explore live businesses or open your booking storefront today.
            </h2>
          </div>

          <div className="flex flex-wrap gap-3">
            <Link
              to="/discover"
              className={buttonClassName({ variant: 'light', size: 'lg' })}
            >
              <span>Browse Directory</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
            <Link
              to={isAuthenticated ? '/admin' : '/register?intent=business'}
              className={buttonClassName({ variant: 'dark-outline', size: 'lg' })}
            >
              <span>Launch a Business</span>
            </Link>
          </div>
        </div>
      </section>

      {/* Multi-Column Navigation Footer */}
      <footer
        aria-label="Site directory"
        className="rounded-2xl border border-slate-200 bg-white px-6 py-10 sm:px-10"
      >
        <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2 font-display text-base font-bold text-slate-900">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#0F766E] text-white">
                <CalendarCheck className="h-4 w-4" aria-hidden="true" />
              </span>
              <span>SlotFlow</span>
            </div>
            <p className="text-xs leading-relaxed text-slate-600">
              Multi-business appointment scheduling, real-time slot holds, and integrated payment
              checkout.
            </p>
          </div>

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-900">
              For Customers
            </h3>
            <ul className="mt-3 space-y-2 text-sm text-slate-600">
              <li>
                <Link to="/discover" className="hover:text-[#0F766E] hover:underline">
                  Discover Businesses
                </Link>
              </li>
              <li>
                <Link to="/customer" className="hover:text-[#0F766E] hover:underline">
                  My Bookings &amp; Receipts
                </Link>
              </li>
              <li>
                <Link to="/register" className="hover:text-[#0F766E] hover:underline">
                  Create Customer Account
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-900">
              For Businesses
            </h3>
            <ul className="mt-3 space-y-2 text-sm text-slate-600">
              <li>
                <Link
                  to="/register?intent=business"
                  className="hover:text-[#0F766E] hover:underline"
                >
                  Launch a Business
                </Link>
              </li>
              <li>
                <Link to="/admin" className="hover:text-[#0F766E] hover:underline">
                  Business Admin Dashboard
                </Link>
              </li>
              <li>
                <Link to="/provider" className="hover:text-[#0F766E] hover:underline">
                  Provider Schedule Portal
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-900">
              Account &amp; Access
            </h3>
            <ul className="mt-3 space-y-2 text-sm text-slate-600">
              <li>
                <Link to="/login" className="hover:text-[#0F766E] hover:underline">
                  Sign In
                </Link>
              </li>
              <li>
                <Link to="/forgot-password" className="hover:text-[#0F766E] hover:underline">
                  Reset Password
                </Link>
              </li>
              <li>
                <Link to="/account" className="hover:text-[#0F766E] hover:underline">
                  Account &amp; Security
                </Link>
              </li>
            </ul>
          </div>
        </div>
      </footer>
    </div>
  );
}
