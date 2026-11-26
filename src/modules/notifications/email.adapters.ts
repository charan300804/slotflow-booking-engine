import crypto from 'node:crypto';
import { Resend } from 'resend';
import { env } from '../../core/env';
import type { EmailProviderName } from './email-outbox.model';

export interface EmailSendInput {
  to: string;
  from: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
}

export interface EmailSendResult {
  provider: EmailProviderName;
  messageId: string;
}

export class EmailQuotaError extends Error {
  public readonly retryAfterSeconds?: number;
  public readonly statusCode = 429;

  constructor(message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'EmailQuotaError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class EmailTransientError extends Error {
  public readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'EmailTransientError';
    this.statusCode = statusCode;
  }
}

export class EmailPermanentError extends Error {
  public readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'EmailPermanentError';
    this.statusCode = statusCode;
  }
}

export interface EmailSender {
  readonly provider: EmailProviderName;
  send(input: EmailSendInput): Promise<EmailSendResult>;
}

export type MockSendInterceptor = (
  input: EmailSendInput,
) => Promise<EmailSendResult | void> | EmailSendResult | void;

export class MockEmailSender implements EmailSender {
  public readonly provider: EmailProviderName = 'MOCK';
  public readonly sentMessages: Array<EmailSendInput & { messageId: string; sentAt: Date }> = [];
  private interceptor: MockSendInterceptor | null = null;

  public setInterceptor(interceptor: MockSendInterceptor | null): void {
    this.interceptor = interceptor;
  }

  public clear(): void {
    this.sentMessages.length = 0;
  }

  public async send(input: EmailSendInput): Promise<EmailSendResult> {
    if (this.interceptor) {
      const intercepted = await this.interceptor(input);
      if (intercepted) {
        this.sentMessages.push({
          ...input,
          messageId: intercepted.messageId,
          sentAt: new Date(),
        });
        return intercepted;
      }
    }

    const messageId = `mock_${crypto.randomUUID()}`;
    this.sentMessages.push({
      ...input,
      messageId,
      sentAt: new Date(),
    });
    return { provider: 'MOCK', messageId };
  }
}

function parseRetryAfterHeader(headerVal: string | null | undefined): number | undefined {
  if (!headerVal) return undefined;
  const trimmed = headerVal.trim();
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.ceil(numeric);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(1, Math.ceil((dateMs - Date.now()) / 1000));
  }
  return undefined;
}

export class ResendEmailSender implements EmailSender {
  public readonly provider: EmailProviderName = 'RESEND';
  private readonly client: Resend;

  constructor(apiKey: string) {
    this.client = new Resend(apiKey);
  }

  public async send(input: EmailSendInput): Promise<EmailSendResult> {
    const response = await this.client.emails.send(
      {
        from: input.from,
        to: input.to,
        subject: input.subject,
        html: input.html,
        text: input.text,
        headers: {
          'X-Entity-Ref-ID': input.idempotencyKey,
        },
      },
      { idempotencyKey: input.idempotencyKey },
    );

    if (response.error) {
      const errObj = response.error as {
        message?: string;
        name?: string;
        statusCode?: number;
      };
      const statusCode = errObj.statusCode;
      const msg = errObj.message ?? 'Resend send failed';

      if (
        statusCode === 429 ||
        errObj.name === 'rate_limit_exceeded' ||
        errObj.name === 'daily_quota_exceeded'
      ) {
        throw new EmailQuotaError(msg);
      }
      if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) {
        throw new EmailPermanentError(msg, statusCode);
      }
      throw new EmailTransientError(msg, statusCode);
    }

    return {
      provider: 'RESEND',
      messageId: response.data?.id ?? `resend_${crypto.randomUUID()}`,
    };
  }
}

export class BrevoEmailSender implements EmailSender {
  public readonly provider: EmailProviderName = 'BREVO';
  private readonly apiKey: string;
  private readonly endpoint = 'https://api.brevo.com/v3/smtp/email';

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  public async send(input: EmailSendInput): Promise<EmailSendResult> {
    const parsedFrom = parseFromHeader(input.from);
    const res = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key': this.apiKey,
        'X-Idempotency-Key': input.idempotencyKey,
      },
      body: JSON.stringify({
        sender: parsedFrom,
        to: [{ email: input.to }],
        subject: input.subject,
        htmlContent: input.html,
        textContent: input.text,
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (res.status === 429) {
      const retryAfter = parseRetryAfterHeader(res.headers.get('retry-after'));
      throw new EmailQuotaError(`Brevo daily/rate quota exceeded (429)`, retryAfter);
    }

    const bodyText = await res.text();
    if (!res.ok) {
      if (res.status >= 400 && res.status < 500) {
        throw new EmailPermanentError(
          `Brevo rejected email (${res.status}): ${bodyText.slice(0, 200)}`,
          res.status,
        );
      }
      throw new EmailTransientError(
        `Brevo transient error (${res.status}): ${bodyText.slice(0, 200)}`,
        res.status,
      );
    }

    let messageId = `brevo_${crypto.randomUUID()}`;
    try {
      const parsed = JSON.parse(bodyText) as { messageId?: string };
      if (typeof parsed.messageId === 'string' && parsed.messageId.length > 0) {
        messageId = parsed.messageId;
      }
    } catch {
      // Keep generated fallback id if response body is non-JSON
    }

    return { provider: 'BREVO', messageId };
  }
}

function parseFromHeader(from: string): { name?: string; email: string } {
  const match = /^(.*?)<([^>]+)>$/.exec(from.trim());
  if (match) {
    const name = match[1]?.trim().replace(/^["']|["']$/g, '');
    const email = match[2]!.trim();
    return name ? { name, email } : { email };
  }
  return { email: from.trim() };
}

export function createEmailSender(): EmailSender {
  if (env.EMAIL_PROVIDER === 'resend' && env.RESEND_API_KEY) {
    return new ResendEmailSender(env.RESEND_API_KEY);
  }
  if (env.EMAIL_PROVIDER === 'brevo' && env.BREVO_API_KEY) {
    return new BrevoEmailSender(env.BREVO_API_KEY);
  }
  return new MockEmailSender();
}

export const defaultMockEmailSender = new MockEmailSender();
