import { ValidationError } from '../../core/errors';
import type { EmailTemplateKey } from './email-outbox.model';

export interface EmailTemplatePayloadMap {
  REGISTRATION_CONFIRMATION: {
    fullName: string;
    tenantName?: string;
  };
  BOOKING_HOLD_CREATED: {
    customerName: string;
    tenantName: string;
    bookingCode: string;
    serviceName: string;
    providerName: string;
    appointmentLocal: string;
    holdExpiresLocal: string;
    amountFormatted: string;
  };
  BOOKING_CONFIRMED: {
    customerName: string;
    tenantName: string;
    bookingCode: string;
    serviceName: string;
    providerName: string;
    appointmentLocal: string;
    amountFormatted: string;
    notes?: string;
  };
  BOOKING_CANCELLED: {
    customerName: string;
    tenantName: string;
    bookingCode: string;
    serviceName: string;
    appointmentLocal: string;
    reason?: string;
    refundInitiated?: boolean;
  };
  BOOKING_EXPIRED: {
    customerName: string;
    tenantName: string;
    bookingCode: string;
    serviceName: string;
    appointmentLocal: string;
  };
  PAYMENT_FAILED: {
    customerName: string;
    tenantName: string;
    bookingCode: string;
    serviceName: string;
    failureReason?: string;
  };
  PROVIDER_BOOKING_NOTIFICATION: {
    providerName: string;
    tenantName: string;
    bookingCode: string;
    serviceName: string;
    customerName: string;
    appointmentLocal: string;
    eventType: 'CONFIRMED' | 'CANCELLED' | 'REFUNDED';
    notes?: string;
  };
  BOOKING_REMINDER: {
    customerName: string;
    tenantName: string;
    bookingCode: string;
    serviceName: string;
    providerName: string;
    appointmentLocal: string;
  };
  REFUND_PROCESSED: {
    customerName: string;
    tenantName: string;
    bookingCode: string;
    amountFormatted: string;
    reason?: string;
  };
  LATE_PAYMENT_REFUND_NOTICE: {
    customerName: string;
    tenantName: string;
    bookingCode: string;
    amountFormatted: string;
  };
  ADMIN_RECONCILIATION_ALERT: {
    tenantName: string;
    bookingCode: string;
    bookingId: string;
    paymentId?: string;
    reconciliationStatus: string;
    summary: string;
  };
  USER_INVITATION: {
    inviteeName?: string;
    tenantName: string;
    role: string;
    inviteUrl: string;
    expiresInHours: number;
  };
  PASSWORD_RESET: {
    fullName: string;
    resetUrl: string;
    expiresInMinutes: number;
  };
}

export type AnyEmailTemplatePayload = EmailTemplatePayloadMap[EmailTemplateKey];

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
};

export function escapeHtml(input: unknown): string {
  let str: string;
  if (typeof input === 'string') {
    str = input;
  } else if (typeof input === 'number' || typeof input === 'boolean' || typeof input === 'bigint') {
    str = String(input);
  } else if (input === null || input === undefined) {
    str = '';
  } else {
    str = JSON.stringify(input) ?? '';
  }
  return str.replace(/[&<>"'`]/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

function sanitizeHttpUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // Fall through to validation error
  }
  throw new ValidationError('Email action URL must be a valid http or https URL');
}

function wrapHtmlLayout(title: string, bodyHtml: string): string {
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    '</head>',
    '<body style="margin:0;padding:24px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#0f172a;">',
    '<div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:8px;padding:24px;">',
    bodyHtml,
    '<hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0 12px;">',
    '<p style="margin:0;font-size:12px;color:#64748b;">Automated transactional notification.</p>',
    '</div>',
    '</body>',
    '</html>',
  ].join('');
}

function str(val: unknown, fallback = ''): string {
  return typeof val === 'string' && val.trim().length > 0 ? val : fallback;
}

export function renderEmailTemplate<K extends EmailTemplateKey>(
  templateKey: K,
  rawPayload: Record<string, unknown>,
  subjectOverride?: string,
): RenderedEmail {
  const p = rawPayload;
  let defaultSubject = '';
  let bodyHtml = '';
  let text = '';

  switch (templateKey) {
    case 'REGISTRATION_CONFIRMATION': {
      const fullName = str(p.fullName, 'Customer');
      const tenantName = str(p.tenantName);
      defaultSubject = tenantName ? `Welcome to ${tenantName}` : 'Welcome — Your account is ready';
      bodyHtml = `
        <h2 style="margin-top:0;">Welcome, ${escapeHtml(fullName)}</h2>
        <p>Your account has been created${tenantName ? ` for <strong>${escapeHtml(tenantName)}</strong>` : ''}.</p>
      `;
      text = `Welcome, ${fullName}. Your account has been created${tenantName ? ` for ${tenantName}` : ''}.`;
      break;
    }

    case 'BOOKING_HOLD_CREATED': {
      const customerName = str(p.customerName, 'Customer');
      const tenantName = str(p.tenantName, 'Provider');
      const bookingCode = str(p.bookingCode);
      const serviceName = str(p.serviceName);
      const providerName = str(p.providerName);
      const appointmentLocal = str(p.appointmentLocal);
      const holdExpiresLocal = str(p.holdExpiresLocal);
      const amountFormatted = str(p.amountFormatted);
      defaultSubject = `[${tenantName}] Complete payment for booking ${bookingCode}`;
      bodyHtml = `
        <h2 style="margin-top:0;">Slot Held — Complete Checkout</h2>
        <p>Hi ${escapeHtml(customerName)},</p>
        <p>Your slot for <strong>${escapeHtml(serviceName)}</strong> with <strong>${escapeHtml(providerName)}</strong> at <strong>${escapeHtml(appointmentLocal)}</strong> is temporarily held until <strong>${escapeHtml(holdExpiresLocal)}</strong>.</p>
        <p>Booking Code: <strong>${escapeHtml(bookingCode)}</strong> | Amount Due: <strong>${escapeHtml(amountFormatted)}</strong></p>
      `;
      text = `Hi ${customerName}, your slot for ${serviceName} with ${providerName} at ${appointmentLocal} (code ${bookingCode}, ${amountFormatted}) is held until ${holdExpiresLocal}.`;
      break;
    }

    case 'BOOKING_CONFIRMED': {
      const customerName = str(p.customerName, 'Customer');
      const tenantName = str(p.tenantName, 'Provider');
      const bookingCode = str(p.bookingCode);
      const serviceName = str(p.serviceName);
      const providerName = str(p.providerName);
      const appointmentLocal = str(p.appointmentLocal);
      const amountFormatted = str(p.amountFormatted);
      const notes = str(p.notes);
      defaultSubject = `[${tenantName}] Booking confirmed (${bookingCode})`;
      bodyHtml = `
        <h2 style="margin-top:0;">Booking Confirmed</h2>
        <p>Hi ${escapeHtml(customerName)},</p>
        <p>Your appointment with <strong>${escapeHtml(tenantName)}</strong> is confirmed.</p>
        <ul>
          <li>Booking Code: <strong>${escapeHtml(bookingCode)}</strong></li>
          <li>Service: ${escapeHtml(serviceName)}</li>
          <li>Provider: ${escapeHtml(providerName)}</li>
          <li>When: ${escapeHtml(appointmentLocal)}</li>
          <li>Paid: ${escapeHtml(amountFormatted)}</li>
        </ul>
        ${notes ? `<p>Notes: ${escapeHtml(notes)}</p>` : ''}
      `;
      text = `Booking confirmed (${bookingCode}): ${serviceName} with ${providerName} at ${appointmentLocal}. Paid: ${amountFormatted}.${notes ? ` Notes: ${notes}` : ''}`;
      break;
    }

    case 'BOOKING_CANCELLED': {
      const customerName = str(p.customerName, 'Customer');
      const tenantName = str(p.tenantName, 'Provider');
      const bookingCode = str(p.bookingCode);
      const serviceName = str(p.serviceName);
      const appointmentLocal = str(p.appointmentLocal);
      const reason = str(p.reason);
      const refundInitiated = Boolean(p.refundInitiated);
      defaultSubject = `[${tenantName}] Booking cancelled (${bookingCode})`;
      bodyHtml = `
        <h2 style="margin-top:0;">Booking Cancelled</h2>
        <p>Hi ${escapeHtml(customerName)},</p>
        <p>Your booking <strong>${escapeHtml(bookingCode)}</strong> (${escapeHtml(serviceName)} on ${escapeHtml(appointmentLocal)}) has been cancelled.</p>
        ${reason ? `<p>Reason: ${escapeHtml(reason)}</p>` : ''}
        ${refundInitiated ? '<p>A full refund has been initiated and will appear per your payment method processing times.</p>' : ''}
      `;
      text = `Booking ${bookingCode} (${serviceName} on ${appointmentLocal}) was cancelled.${reason ? ` Reason: ${reason}.` : ''}${refundInitiated ? ' A full refund has been initiated.' : ''}`;
      break;
    }

    case 'BOOKING_EXPIRED': {
      const customerName = str(p.customerName, 'Customer');
      const tenantName = str(p.tenantName, 'Provider');
      const bookingCode = str(p.bookingCode);
      const serviceName = str(p.serviceName);
      const appointmentLocal = str(p.appointmentLocal);
      defaultSubject = `[${tenantName}] Booking hold expired (${bookingCode})`;
      bodyHtml = `
        <h2 style="margin-top:0;">Booking Hold Expired</h2>
        <p>Hi ${escapeHtml(customerName)},</p>
        <p>Your temporary hold <strong>${escapeHtml(bookingCode)}</strong> for ${escapeHtml(serviceName)} (${escapeHtml(appointmentLocal)}) expired before payment completed, and the slot has been released.</p>
      `;
      text = `Your booking hold ${bookingCode} for ${serviceName} (${appointmentLocal}) expired before payment completed.`;
      break;
    }

    case 'PAYMENT_FAILED': {
      const customerName = str(p.customerName, 'Customer');
      const tenantName = str(p.tenantName, 'Provider');
      const bookingCode = str(p.bookingCode);
      const serviceName = str(p.serviceName);
      const failureReason = str(p.failureReason);
      defaultSubject = `[${tenantName}] Payment failed for booking ${bookingCode}`;
      bodyHtml = `
        <h2 style="margin-top:0;">Payment Failed</h2>
        <p>Hi ${escapeHtml(customerName)},</p>
        <p>The payment attempt for booking <strong>${escapeHtml(bookingCode)}</strong> (${escapeHtml(serviceName)}) did not succeed.</p>
        ${failureReason ? `<p>Details: ${escapeHtml(failureReason)}</p>` : ''}
      `;
      text = `Payment failed for booking ${bookingCode} (${serviceName}).${failureReason ? ` Details: ${failureReason}` : ''}`;
      break;
    }

    case 'PROVIDER_BOOKING_NOTIFICATION': {
      const providerName = str(p.providerName, 'Provider');
      const tenantName = str(p.tenantName, 'Workspace');
      const bookingCode = str(p.bookingCode);
      const serviceName = str(p.serviceName);
      const customerName = str(p.customerName);
      const appointmentLocal = str(p.appointmentLocal);
      const eventType = str(p.eventType, 'CONFIRMED');
      const notes = str(p.notes);
      defaultSubject = `[${tenantName}] Booking ${eventType.toLowerCase()}: ${bookingCode}`;
      bodyHtml = `
        <h2 style="margin-top:0;">Schedule Update (${escapeHtml(eventType)})</h2>
        <p>Hi ${escapeHtml(providerName)},</p>
        <p>Booking <strong>${escapeHtml(bookingCode)}</strong> (${escapeHtml(serviceName)} for ${escapeHtml(customerName)} at ${escapeHtml(appointmentLocal)}) is now <strong>${escapeHtml(eventType)}</strong>.</p>
        ${notes ? `<p>Customer Notes: ${escapeHtml(notes)}</p>` : ''}
      `;
      text = `Hi ${providerName}, booking ${bookingCode} (${serviceName} for ${customerName} at ${appointmentLocal}) is now ${eventType}.${notes ? ` Notes: ${notes}` : ''}`;
      break;
    }

    case 'BOOKING_REMINDER': {
      const customerName = str(p.customerName, 'Customer');
      const tenantName = str(p.tenantName, 'Provider');
      const bookingCode = str(p.bookingCode);
      const serviceName = str(p.serviceName);
      const providerName = str(p.providerName);
      const appointmentLocal = str(p.appointmentLocal);
      defaultSubject = `[${tenantName}] Reminder: Upcoming appointment (${bookingCode})`;
      bodyHtml = `
        <h2 style="margin-top:0;">Appointment Reminder</h2>
        <p>Hi ${escapeHtml(customerName)},</p>
        <p>This is a reminder for your upcoming <strong>${escapeHtml(serviceName)}</strong> with <strong>${escapeHtml(providerName)}</strong> at <strong>${escapeHtml(appointmentLocal)}</strong> (Booking ${escapeHtml(bookingCode)}).</p>
      `;
      text = `Reminder: ${serviceName} with ${providerName} at ${appointmentLocal} (Booking ${bookingCode}).`;
      break;
    }

    case 'REFUND_PROCESSED': {
      const customerName = str(p.customerName, 'Customer');
      const tenantName = str(p.tenantName, 'Provider');
      const bookingCode = str(p.bookingCode);
      const amountFormatted = str(p.amountFormatted);
      const reason = str(p.reason);
      defaultSubject = `[${tenantName}] Refund processed (${bookingCode})`;
      bodyHtml = `
        <h2 style="margin-top:0;">Refund Processed</h2>
        <p>Hi ${escapeHtml(customerName)},</p>
        <p>A full refund of <strong>${escapeHtml(amountFormatted)}</strong> for booking <strong>${escapeHtml(bookingCode)}</strong> has been processed.</p>
        ${reason ? `<p>Reason: ${escapeHtml(reason)}</p>` : ''}
      `;
      text = `A full refund of ${amountFormatted} for booking ${bookingCode} has been processed.${reason ? ` Reason: ${reason}` : ''}`;
      break;
    }

    case 'LATE_PAYMENT_REFUND_NOTICE': {
      const customerName = str(p.customerName, 'Customer');
      const tenantName = str(p.tenantName, 'Provider');
      const bookingCode = str(p.bookingCode);
      const amountFormatted = str(p.amountFormatted);
      defaultSubject = `[${tenantName}] Automatic refund for expired booking ${bookingCode}`;
      bodyHtml = `
        <h2 style="margin-top:0;">Automatic Refund Issued</h2>
        <p>Hi ${escapeHtml(customerName)},</p>
        <p>Your payment of <strong>${escapeHtml(amountFormatted)}</strong> arrived after the hold for booking <strong>${escapeHtml(bookingCode)}</strong> had expired. An automatic full refund has been issued so you can choose a new open slot.</p>
      `;
      text = `Your payment of ${amountFormatted} arrived after hold ${bookingCode} expired. An automatic full refund has been issued.`;
      break;
    }

    case 'ADMIN_RECONCILIATION_ALERT': {
      const tenantName = str(p.tenantName, 'Workspace');
      const bookingCode = str(p.bookingCode);
      const bookingId = str(p.bookingId);
      const paymentId = str(p.paymentId);
      const reconciliationStatus = str(p.reconciliationStatus);
      const summary = str(p.summary);
      defaultSubject = `[${tenantName}] Reconciliation Alert: ${bookingCode} (${reconciliationStatus})`;
      bodyHtml = `
        <h2 style="margin-top:0;">Payment Reconciliation Alert</h2>
        <p>Workspace: <strong>${escapeHtml(tenantName)}</strong></p>
        <ul>
          <li>Booking: ${escapeHtml(bookingCode)} (${escapeHtml(bookingId)})</li>
          ${paymentId ? `<li>Payment ID: ${escapeHtml(paymentId)}</li>` : ''}
          <li>Status: <strong>${escapeHtml(reconciliationStatus)}</strong></li>
        </ul>
        <p>${escapeHtml(summary)}</p>
      `;
      text = `Reconciliation alert for ${tenantName}: Booking ${bookingCode} (${bookingId}), status ${reconciliationStatus}. ${summary}`;
      break;
    }

    case 'USER_INVITATION': {
      const inviteeName = str(p.inviteeName, 'there');
      const tenantName = str(p.tenantName, 'Workspace');
      const role = str(p.role, 'STAFF');
      const inviteUrl = sanitizeHttpUrl(str(p.inviteUrl));
      const expiresInHours = typeof p.expiresInHours === 'number' ? p.expiresInHours : 72;
      defaultSubject = `You're invited to join ${tenantName}`;
      bodyHtml = `
        <h2 style="margin-top:0;">Team Invitation</h2>
        <p>Hi ${escapeHtml(inviteeName)},</p>
        <p>You have been invited to join <strong>${escapeHtml(tenantName)}</strong> as <strong>${escapeHtml(role)}</strong>.</p>
        <p><a href="${escapeHtml(inviteUrl)}" style="display:inline-block;padding:10px 16px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:6px;">Accept Invitation</a></p>
        <p style="font-size:13px;color:#475569;">This link expires in ${escapeHtml(expiresInHours)} hours.</p>
      `;
      text = `You are invited to join ${tenantName} as ${role}. Accept at: ${inviteUrl} (expires in ${expiresInHours} hours).`;
      break;
    }

    case 'PASSWORD_RESET': {
      const fullName = str(p.fullName, 'User');
      const resetUrl = sanitizeHttpUrl(str(p.resetUrl));
      const expiresInMinutes = typeof p.expiresInMinutes === 'number' ? p.expiresInMinutes : 15;
      defaultSubject = 'Reset your password';
      bodyHtml = `
        <h2 style="margin-top:0;">Password Reset Request</h2>
        <p>Hi ${escapeHtml(fullName)},</p>
        <p>Click below to reset your password. If you did not request this, you can safely ignore this email.</p>
        <p><a href="${escapeHtml(resetUrl)}" style="display:inline-block;padding:10px 16px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:6px;">Reset Password</a></p>
        <p style="font-size:13px;color:#475569;">This link expires in ${escapeHtml(expiresInMinutes)} minutes.</p>
      `;
      text = `Hi ${fullName}, reset your password at: ${resetUrl} (expires in ${expiresInMinutes} minutes).`;
      break;
    }

    default: {
      const exhaustiveCheck: never = templateKey;
      throw new ValidationError(`Unsupported email template key: ${String(exhaustiveCheck)}`);
    }
  }

  const finalSubject = (subjectOverride?.trim() || defaultSubject).slice(0, 200);
  return {
    subject: finalSubject,
    html: wrapHtmlLayout(finalSubject, bodyHtml),
    text,
  };
}
