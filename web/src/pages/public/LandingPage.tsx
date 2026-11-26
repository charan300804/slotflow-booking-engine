import {
  ArrowRight,
  Building2,
  CalendarCheck,
  Compass,
  CreditCard,
  Lock,
  Radio,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../lib/auth-context';
import { Badge, Button, Card, CardContent } from '../../components/Ui';

const FEATURES = [
  {
    icon: Lock,
    title: 'Concurrency-Safe Slot Holds',
    description:
      '15-minute UTC slot grid with transactional slot claims prevents double-bookings under concurrent traffic.',
  },
  {
    icon: Radio,
    title: 'Live Socket.IO Availability',
    description:
      'Slots update in real time across browsers as holds are created, confirmed, expired, or cancelled.',
  },
  {
    icon: CreditCard,
    title: 'Stripe & Razorpay Checkout',
    description:
      'Idempotent booking creation paired with webhook-verified payment capture and automatic late-payment reconciliation.',
  },
  {
    icon: Building2,
    title: 'Isolated Multi-Tenant Workspaces',
    description:
      'Every business gets its own public storefront, services catalog, providers, timezone rules, and RBAC team.',
  },
];

export function LandingPage() {
  const { isAuthenticated } = useAuth();

  return (
    <div className="space-y-16 py-6">
      <section className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white px-6 py-14 shadow-xs sm:px-12 lg:py-20">
        <div className="mx-auto max-w-3xl text-center">
          <div className="mb-4 flex justify-center">
            <Badge variant="info" className="gap-1.5 px-3 py-1 text-xs">
              <Zap className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Multi-Tenant SaaS Booking &amp; Payment Engine</span>
            </Badge>
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-5xl">
            Bookings, live availability, and payments in one unified platform
          </h1>
          <p className="mt-5 text-base leading-relaxed text-slate-600 sm:text-lg">
            Discover verified clinics, coaches, mentors, and fitness studios—or launch your own
            multi-provider booking storefront with real-time slot holds and Stripe or Razorpay
            checkout.
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link to="/discover">
              <Button size="lg">
                <Compass className="h-4 w-4" aria-hidden="true" />
                <span>Discover Businesses</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </Link>

            <Link to={isAuthenticated ? '/admin' : '/register'}>
              <Button variant="secondary" size="lg">
                <Building2 className="h-4 w-4" aria-hidden="true" />
                <span>Register a Business</span>
              </Button>
            </Link>

            {!isAuthenticated ? (
              <Link to="/login">
                <Button variant="ghost" size="lg">
                  <span>Sign In</span>
                </Button>
              </Link>
            ) : (
              <Link to="/customer">
                <Button variant="ghost" size="lg">
                  <CalendarCheck className="h-4 w-4" aria-hidden="true" />
                  <span>My Bookings</span>
                </Button>
              </Link>
            )}
          </div>
        </div>
      </section>

      <section aria-labelledby="platform-features-heading" className="space-y-6">
        <div className="text-center">
          <h2 id="platform-features-heading" className="text-2xl font-bold text-slate-900">
            Built for reliable scheduling at scale
          </h2>
          <p className="mt-2 text-sm text-slate-600">
            Engineered with strict tenant isolation, idempotent APIs, and real-time event streams.
          </p>
        </div>

        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map((feature) => {
            const Icon = feature.icon;
            return (
              <Card key={feature.title} className="h-full">
                <CardContent className="flex h-full flex-col gap-3 p-6">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-50 text-blue-700">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <h3 className="text-base font-semibold text-slate-900">{feature.title}</h3>
                  <p className="text-sm leading-relaxed text-slate-600">{feature.description}</p>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-slate-900 px-6 py-10 text-white sm:px-10">
        <div className="flex flex-col items-start justify-between gap-6 md:flex-row md:items-center">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 text-sm font-medium text-blue-300">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>Ready to book or host your services?</span>
            </div>
            <h2 className="text-xl font-bold sm:text-2xl">
              Explore active businesses or launch your tenant workspace in seconds.
            </h2>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link to="/discover">
              <Button className="bg-white text-slate-900 hover:bg-slate-100">
                <span>Browse Directory</span>
              </Button>
            </Link>
            <Link to={isAuthenticated ? '/admin' : '/register'}>
              <Button variant="secondary" className="border-slate-700 bg-slate-800 text-white hover:bg-slate-700">
                <span>Create Workspace</span>
              </Button>
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
