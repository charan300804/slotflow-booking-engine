import cookieParser from 'cookie-parser';
import express, { type Express, type Router } from 'express';
import swaggerUi from 'swagger-ui-express';
import { env } from './core/env';
import { NotFoundError } from './core/errors';
import {
  corsMiddleware,
  errorHandlerMiddleware,
  generateOpenApiDocument,
  helmetMiddleware,
  nosqlSanitizeMiddleware,
  requestIdMiddleware,
} from './core/http';
import { createHttpLogger } from './core/logger';
import {
  publicAvailabilityRouter,
  tenantAvailabilityRouter,
} from './modules/availability/availability.routes';
import { registerAvailabilityOpenApi } from './modules/availability/availability.schema';
import { bookingRouter, tenantBookingRouter } from './modules/booking/booking.routes';
import { registerBookingOpenApi } from './modules/booking/booking.schema';
import {
  bookingPaymentSessionRouter,
  paymentsRouter,
  tenantPaymentsRouter,
} from './modules/payments/payments.routes';
import { registerPaymentsOpenApi } from './modules/payments/payments.schema';
import { webhooksRouter } from './modules/payments/webhooks.routes';
import { publicCatalogRouter, tenantCatalogRouter } from './modules/catalog/catalog.routes';
import { registerCatalogOpenApi } from './modules/catalog/catalog.schema';
import { healthRouter, registerHealthOpenApi } from './modules/health/health.routes';
import { createAuthRouter } from './modules/identity/auth.routes';
import { type IdentityTenantPort, setIdentityTenantPort } from './modules/identity/identity.ports';
import { registerIdentityOpenApi } from './modules/identity/identity.schema';
import { platformRouter } from './modules/tenants/platform.routes';
import { publicTenantsRouter, tenantsRouter } from './modules/tenants/tenants.routes';
import { registerTenantsOpenApi } from './modules/tenants/tenants.schema';
import { createIdentityTenantPort } from './modules/tenants/tenants.service';
import {
  platformAnalyticsRouter,
  tenantAnalyticsRouter,
} from './modules/analytics/analytics.routes';
import { registerAnalyticsOpenApi } from './modules/analytics/analytics.schema';

export interface CreateAppOptions {
  tenantPort?: IdentityTenantPort;
  webhooksRouter?: Router;
  mountExtraRoutes?: (app: Express) => void;
}

export function registerAllOpenApi(): void {
  registerHealthOpenApi();
  registerIdentityOpenApi();
  registerTenantsOpenApi();
  registerCatalogOpenApi();
  registerAvailabilityOpenApi();
  registerBookingOpenApi();
  registerPaymentsOpenApi();
  registerAnalyticsOpenApi();
}

export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();

  app.set('trust proxy', env.TRUST_PROXY);
  app.disable('x-powered-by');

  app.use(helmetMiddleware);
  app.use(corsMiddleware);
  app.use(requestIdMiddleware);
  app.use(createHttpLogger());
  app.use(cookieParser());

  // Mount raw-body webhook parsing BEFORE express.json so Stripe/Razorpay HMAC verification receives exact Buffer bytes.
  app.use('/api/v1/webhooks', express.raw({ type: 'application/json', limit: '1mb' }));
  app.use('/api/v1/webhooks', options.webhooksRouter ?? webhooksRouter);

  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false, limit: '32kb' }));
  app.use(nosqlSanitizeMiddleware);

  const tenantPort = options.tenantPort ?? createIdentityTenantPort();
  setIdentityTenantPort(tenantPort);

  registerAllOpenApi();

  app.use('/api/v1', healthRouter);
  app.use('/api/v1/auth', createAuthRouter({ tenantPort }));
  app.use('/api/v1/t', publicTenantsRouter);
  app.use('/api/v1/t', publicCatalogRouter);
  app.use('/api/v1/t', publicAvailabilityRouter);
  app.use('/api/v1/tenants', tenantsRouter);
  app.use('/api/v1/tenants', tenantCatalogRouter);
  app.use('/api/v1/tenants', tenantAvailabilityRouter);
  app.use('/api/v1/tenants', tenantBookingRouter);
  app.use('/api/v1/tenants', tenantPaymentsRouter);
  app.use('/api/v1/tenants', tenantAnalyticsRouter);
  app.use('/api/v1/bookings', bookingRouter);
  app.use('/api/v1/bookings', bookingPaymentSessionRouter);
  app.use('/api/v1/payments', paymentsRouter);
  app.use('/api/v1/platform', platformRouter);
  app.use('/api/v1/platform', platformAnalyticsRouter);

  if (options.mountExtraRoutes) {
    options.mountExtraRoutes(app);
  }

  app.get('/api/v1/openapi.json', (_req, res) => {
    res.status(200).json(generateOpenApiDocument());
  });

  if (env.NODE_ENV !== 'production') {
    const openApiDocument = generateOpenApiDocument();
    app.use(
      '/api/v1/docs',
      swaggerUi.serve,
      swaggerUi.setup(openApiDocument, {
        customSiteTitle: 'Booking Engine API v1 Docs',
      }),
    );
  }

  app.use((req, _res, next) => {
    next(
      new NotFoundError('RESOURCE_NOT_FOUND', `Route not found: ${req.method} ${req.originalUrl}`),
    );
  });

  app.use(errorHandlerMiddleware);

  return app;
}
