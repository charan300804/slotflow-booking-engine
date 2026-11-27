import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { CreditCard, ExternalLink } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Alert, Button, formatMoney } from './Ui';

interface RazorpayInstance {
  open: () => void;
  on: (event: string, cb: (resp: unknown) => void) => void;
}

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: {
    name?: string;
    email?: string;
  };
  handler: (response: {
    razorpay_payment_id: string;
    razorpay_order_id: string;
    razorpay_signature: string;
  }) => void;
  modal?: {
    ondismiss?: () => void;
  };
}

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => RazorpayInstance;
  }
}

let stripePromiseCache: Promise<Stripe | null> | null = null;
function getStripePromise(): Promise<Stripe | null> | null {
  const key = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY as string | undefined;
  if (!key || key.includes('replace_me')) {
    return null;
  }
  if (!stripePromiseCache) {
    stripePromiseCache = loadStripe(key);
  }
  return stripePromiseCache;
}

let razorpayScriptPromise: Promise<void> | null = null;
function loadRazorpayCheckoutScript(): Promise<void> {
  if (typeof window !== 'undefined' && window.Razorpay) {
    return Promise.resolve();
  }
  if (!razorpayScriptPromise) {
    razorpayScriptPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        razorpayScriptPromise = null;
        reject(new Error('Failed to load Razorpay Checkout script.'));
      };
      document.body.appendChild(script);
    });
  }
  return razorpayScriptPromise;
}

function StripeInnerForm({
  amountMinor,
  currency,
  onSubmitted,
}: {
  amountMinor: number;
  currency: string;
  onSubmitted: () => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements) {
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const result = await stripe.confirmPayment({
        elements,
        redirect: 'if_required',
      });
      if (result.error) {
        setErrorMsg(result.error.message ?? 'Payment confirmation failed.');
      } else {
        setSubmitted(true);
        onSubmitted();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unexpected payment error.');
    } finally {
      setSubmitting(false);
    }
  };

  if (submitted) {
    return (
      <Alert variant="info" title="Payment submitted">
        Stripe is processing your payment. Waiting for webhook confirmation...
      </Alert>
    );
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
      <div className="rounded-lg border border-slate-200 bg-white p-3">
        <PaymentElement />
      </div>
      {errorMsg ? <Alert variant="error">{errorMsg}</Alert> : null}
      <Button type="submit" size="lg" loading={submitting} disabled={!stripe || !elements}>
        <CreditCard className="h-4 w-4" aria-hidden="true" />
        <span>Pay {formatMoney(amountMinor, currency)} with Stripe</span>
      </Button>
    </form>
  );
}

export function StripeCheckoutWidget({
  clientSecret,
  amountMinor,
  currency,
  onSubmitted,
}: {
  clientSecret: string;
  amountMinor: number;
  currency: string;
  onSubmitted: () => void;
}) {
  const stripePromise = useMemo(() => getStripePromise(), []);

  if (!stripePromise) {
    return (
      <Alert variant="warning" title="Stripe publishable key not configured">
        Set <code>VITE_STRIPE_PUBLISHABLE_KEY</code> in <code>web/.env</code> to render the Stripe
        card form.
      </Alert>
    );
  }

  return (
    <Elements stripe={stripePromise} options={{ clientSecret }}>
      <StripeInnerForm
        amountMinor={amountMinor}
        currency={currency}
        onSubmitted={onSubmitted}
      />
    </Elements>
  );
}

export function RazorpayCheckoutWidget({
  keyId,
  orderId,
  amountMinor,
  currency,
  businessName,
  description,
  customerName,
  customerEmail,
  onSubmitted,
}: {
  keyId?: string;
  orderId: string;
  amountMinor: number;
  currency: string;
  businessName: string;
  description: string;
  customerName?: string;
  customerEmail?: string;
  onSubmitted: () => void;
}) {
  const [opening, setOpening] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const resolvedKey =
    keyId || (import.meta.env.VITE_RAZORPAY_KEY_ID as string | undefined) || '';

  const handleOpen = async () => {
    if (!resolvedKey || resolvedKey.includes('replace_me')) {
      setErrorMsg('Razorpay Key ID is not configured.');
      return;
    }
    setOpening(true);
    setErrorMsg(null);
    try {
      await loadRazorpayCheckoutScript();
      if (!window.Razorpay) {
        throw new Error('Razorpay Checkout failed to initialize.');
      }
      const rzp = new window.Razorpay({
        key: resolvedKey,
        amount: amountMinor,
        currency,
        name: businessName,
        description,
        order_id: orderId,
        prefill: {
          ...(customerName ? { name: customerName } : {}),
          ...(customerEmail ? { email: customerEmail } : {}),
        },
        handler: () => {
          setSubmitted(true);
          setOpening(false);
          onSubmitted();
        },
        modal: {
          ondismiss: () => {
            setOpening(false);
          },
        },
      });
      rzp.on('payment.failed', () => {
        setErrorMsg('Razorpay payment failed. You can retry while the hold is active.');
        setOpening(false);
      });
      rzp.open();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not open Razorpay Checkout.');
      setOpening(false);
    }
  };

  if (submitted) {
    return (
      <Alert variant="info" title="Payment submitted">
        Razorpay payment authorized. Waiting for webhook confirmation...
      </Alert>
    );
  }

  return (
    <div className="space-y-3">
      {errorMsg ? <Alert variant="error">{errorMsg}</Alert> : null}
      <Button size="lg" loading={opening} onClick={() => void handleOpen()}>
        <ExternalLink className="h-4 w-4" aria-hidden="true" />
        <span>Pay {formatMoney(amountMinor, currency)} with Razorpay</span>
      </Button>
    </div>
  );
}
