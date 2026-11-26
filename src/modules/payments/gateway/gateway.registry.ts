import type { PaymentGatewayName } from '../../tenants/tenant.model';
import type { PaymentGateway } from './payment-gateway.interface';
import { RazorpayGateway } from './razorpay.gateway';
import { StripeGateway } from './stripe.gateway';

const defaultGateways: Record<PaymentGatewayName, PaymentGateway> = {
  STRIPE: new StripeGateway(),
  RAZORPAY: new RazorpayGateway(),
};

const activeGateways: Record<PaymentGatewayName, PaymentGateway> = {
  STRIPE: defaultGateways.STRIPE,
  RAZORPAY: defaultGateways.RAZORPAY,
};

export function getPaymentGateway(gateway: PaymentGatewayName): PaymentGateway {
  return activeGateways[gateway];
}

export function setPaymentGateway(gateway: PaymentGatewayName, impl: PaymentGateway): void {
  activeGateways[gateway] = impl;
}

export function resetPaymentGateways(gateway?: PaymentGatewayName): void {
  if (gateway) {
    activeGateways[gateway] = defaultGateways[gateway];
    return;
  }
  activeGateways.STRIPE = defaultGateways.STRIPE;
  activeGateways.RAZORPAY = defaultGateways.RAZORPAY;
}
