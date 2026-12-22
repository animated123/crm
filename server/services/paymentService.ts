import crypto from 'node:crypto';
import { db, getNextSequentialCode, runInTransaction } from '../db.ts';
import { broadcastEvent } from '../realtime.ts';
import { getAppSettings } from './settingsService.ts';
import { sendPaymentReceiptEmail } from './billingEmailService.ts';
import type {
  InvoiceRecord,
  PaymentRecord,
  PaystackConfigStatus,
  PaystackTransactionRecord,
} from '../../shared/types.ts';

export interface RecordPaymentInput {
  invoiceId: number;
  method: 'Bank Transfer' | 'Mobile Money' | 'Card Gateway' | 'Cash';
  reference: string;
  amount: number;
  paymentDate?: string;
  notes?: string;
  recordedBy: string;
}

export function insertPaymentAndUpdateInvoiceInTx(input: RecordPaymentInput): {
  payment: PaymentRecord;
  invoice: InvoiceRecord;
} {
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new Error('Payment amount must be greater than zero.');
  }

  const invoice = db
    .prepare('SELECT * FROM invoices WHERE id = ?')
    .get(input.invoiceId) as unknown as InvoiceRecord | undefined;

  if (!invoice) {
    throw new Error('Invoice not found.');
  }

  const receiptNumber = getNextSequentialCode('payments', 'receipt_number', 'RCP-2026-', 501, 3);
  const now = new Date().toISOString();
  const paymentDate = input.paymentDate || now.slice(0, 10);

  const payRes = db
    .prepare(
      `INSERT INTO payments (receipt_number, invoice_id, client_id, method, reference, amount, payment_date, status, notes, recorded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Completed', ?, ?, ?)`,
    )
    .run(
      receiptNumber,
      invoice.id,
      invoice.client_id,
      input.method,
      input.reference.trim(),
      Number(input.amount.toFixed(2)),
      paymentDate,
      input.notes || '',
      input.recordedBy,
      now,
    );

  const sumRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) as paid_total
       FROM payments
       WHERE invoice_id = ? AND status = 'Completed'`,
    )
    .get(invoice.id) as { paid_total: number };

  const amountPaid = Number(sumRow.paid_total.toFixed(2));
  const balanceDue = Math.max(0, Number((invoice.total_amount - amountPaid).toFixed(2)));
  const nextStatus =
    balanceDue <= 0.01 ? 'Paid' : amountPaid > 0 ? 'Partially Paid' : invoice.status;

  db.prepare(
    `UPDATE invoices
     SET amount_paid = ?, balance_due = ?, status = ?
     WHERE id = ?`,
  ).run(amountPaid, balanceDue, nextStatus, invoice.id);

  const payment = db
    .prepare(
      `SELECT p.*, i.invoice_number, c.name as client_name
       FROM payments p
       JOIN invoices i ON i.id = p.invoice_id
       JOIN clients c ON c.id = p.client_id
       WHERE p.id = ?`,
    )
    .get(Number(payRes.lastInsertRowid)) as unknown as PaymentRecord;

  const updatedInvoice = db
    .prepare('SELECT * FROM invoices WHERE id = ?')
    .get(invoice.id) as unknown as InvoiceRecord;

  return { payment, invoice: updatedInvoice };
}

export function recordPaymentAndUpdateInvoice(input: RecordPaymentInput): {
  payment: PaymentRecord;
  invoice: InvoiceRecord;
} {
  const result = runInTransaction(() => insertPaymentAndUpdateInvoiceInTx(input));
  broadcastEvent(
    'payment:recorded',
    {
      paymentId: result.payment.id,
      invoiceId: result.invoice.id,
      status: result.invoice.status,
      balanceDue: result.invoice.balance_due,
    },
    result.invoice.client_id,
  );
  void sendPaymentReceiptEmail({
    paymentId: result.payment.id,
    invoiceId: result.invoice.id,
  }).catch(() => {});
  return result;
}

export function verifyPaymentWebhookSignature(rawPayload: string, signatureHeader: string): boolean {
  const paystackSecret = getPaystackSecretKey();
  if (paystackSecret && signatureHeader) {
    const paystackExpected = crypto
      .createHmac('sha512', paystackSecret)
      .update(rawPayload)
      .digest('hex');
    const a = Buffer.from(signatureHeader.trim(), 'utf8');
    const b = Buffer.from(paystackExpected, 'utf8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return true;
    }
  }

  const secret = process.env.PAYMENT_WEBHOOK_SECRET?.trim();
  if (!secret) {
    return false;
  }
  if (!signatureHeader) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawPayload).digest('hex');
  const sigClean = signatureHeader.replace(/^sha256=/, '').trim();
  const a = Buffer.from(sigClean, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function getPaystackSecretKey(): string {
  return String(process.env.PAYSTACK_SECRET_KEY || '').trim();
}

export function getPaystackConfigStatus(): PaystackConfigStatus {
  const secretKey = getPaystackSecretKey();
  const settings = getAppSettings();
  const mode: PaystackConfigStatus['mode'] = !secretKey
    ? 'unconfigured'
    : secretKey.startsWith('sk_live_')
      ? 'live'
      : 'test';

  return {
    configured: Boolean(secretKey),
    mode,
    currency: settings.default_currency,
    webhook_url: '/api/payments/paystack/webhook',
    supported_channels: ['mobile_money', 'card', 'bank', 'bank_transfer'],
  };
}

export function verifyPaystackWebhookSignature(rawBody: string, signatureHeader: string): boolean {
  const secretKey = getPaystackSecretKey();
  if (!secretKey || !signatureHeader) return false;
  const expected = crypto
    .createHmac('sha512', secretKey)
    .update(rawBody, 'utf8')
    .digest('hex');
  const provided = signatureHeader.trim().toLowerCase();
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected.toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function mapPaystackChannels(channelChoice: string): string[] {
  if (channelChoice === 'Mobile Money') return ['mobile_money'];
  if (channelChoice === 'Card Gateway') return ['card'];
  if (channelChoice === 'Bank Transfer') return ['bank', 'bank_transfer'];
  return ['mobile_money', 'card', 'bank', 'bank_transfer'];
}

function mapPaystackChannelToPaymentMethod(
  channel: string | undefined,
): RecordPaymentInput['method'] {
  const normalized = String(channel || '').toLowerCase();
  if (normalized === 'mobile_money') return 'Mobile Money';
  if (normalized === 'bank' || normalized === 'bank_transfer' || normalized === 'dedicated_nuban') {
    return 'Bank Transfer';
  }
  return 'Card Gateway';
}

function normalizeKenyanMpesaPhone(rawPhone: string): string {
  const cleaned = rawPhone.replace(/[\s()-]/g, '');
  if (/^\+254[17]\d{8}$/.test(cleaned)) return cleaned;
  if (/^254[17]\d{8}$/.test(cleaned)) return `+${cleaned}`;
  if (/^0[17]\d{8}$/.test(cleaned)) return `+254${cleaned.slice(1)}`;
  throw new Error('Enter a valid Kenyan M-Pesa number (e.g. 0712345678 or +254712345678).');
}

function buildPaystackReference(invoiceNumber: string): string {
  const safeInv = invoiceNumber.replace(/[^A-Za-z0-9_-]/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `PSK-${safeInv}-${Date.now().toString(36).toUpperCase()}-${rand}`;
}

export async function initializePaystackTransaction(input: {
  invoiceId: number;
  amount?: number;
  channel?: string;
  email?: string;
  callbackUrl?: string;
  initiatedBy: string;
}): Promise<{
  reference: string;
  access_code: string;
  authorization_url: string;
  amount: number;
  currency: string;
  channel: string;
  customer_email: string;
  invoice_id: number;
  invoice_number: string;
}> {
  const secretKey = getPaystackSecretKey();
  if (!secretKey) {
    throw new Error(
      'Paystack is not configured on the server. Add PAYSTACK_SECRET_KEY in your environment secrets.',
    );
  }

  const invoice = db
    .prepare(
      `SELECT i.*, c.name as client_name, c.email as client_email
       FROM invoices i
       JOIN clients c ON c.id = i.client_id
       WHERE i.id = ?`,
    )
    .get(input.invoiceId) as
    | (InvoiceRecord & { client_name: string; client_email: string })
    | undefined;

  if (!invoice) {
    throw new Error('Invoice not found.');
  }
  if (invoice.balance_due <= 0) {
    throw new Error('Invoice is already fully paid.');
  }

  const requestedAmount =
    input.amount !== undefined && Number.isFinite(Number(input.amount))
      ? Number(Number(input.amount).toFixed(2))
      : Number(invoice.balance_due.toFixed(2));

  if (requestedAmount <= 0 || requestedAmount > Number((invoice.balance_due + 0.01).toFixed(2))) {
    throw new Error(
      `Payment amount must be greater than 0 and cannot exceed the balance due (${invoice.balance_due.toFixed(2)}).`,
    );
  }

  const customerEmail = String(input.email || invoice.client_email || '')
    .trim()
    .toLowerCase();
  if (!customerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
    throw new Error('A valid customer email address is required for Paystack checkout.');
  }

  const settings = getAppSettings();
  const currency = settings.default_currency;
  const amountSubunit = Math.round(requestedAmount * 100);
  const reference = buildPaystackReference(invoice.invoice_number);
  const channelLabel = String(input.channel || 'All Channels');
  const channels = mapPaystackChannels(channelLabel);

  const payload: Record<string, unknown> = {
    email: customerEmail,
    amount: amountSubunit,
    currency,
    reference,
    channels,
    metadata: {
      invoice_id: invoice.id,
      invoice_number: invoice.invoice_number,
      client_id: invoice.client_id,
      client_name: invoice.client_name,
      channel: channelLabel,
      custom_fields: [
        {
          display_name: 'Invoice Number',
          variable_name: 'invoice_number',
          value: invoice.invoice_number,
        },
        {
          display_name: 'Client',
          variable_name: 'client_name',
          value: invoice.client_name,
        },
      ],
    },
  };

  if (input.callbackUrl && /^https?:\/\//i.test(input.callbackUrl)) {
    payload.callback_url = input.callbackUrl;
  }

  const response = await fetch('https://api.paystack.co/transaction/initialize', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const body = (await response.json().catch(() => ({}))) as {
    status?: boolean;
    message?: string;
    data?: {
      authorization_url?: string;
      access_code?: string;
      reference?: string;
    };
  };

  if (!response.ok || !body.status || !body.data?.access_code || !body.data?.authorization_url) {
    throw new Error(body.message || `Paystack initialization failed (${response.status}).`);
  }

  const finalRef = body.data.reference || reference;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO payment_transactions (reference, provider, invoice_id, client_id, amount, currency, channel, customer_email, access_code, authorization_url, status, gateway_response, paid_at, payment_id, created_by, created_at, updated_at)
     VALUES (?, 'paystack', ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', 'Initialized checkout session', NULL, NULL, ?, ?, ?)`,
  ).run(
    finalRef,
    invoice.id,
    invoice.client_id,
    requestedAmount,
    currency,
    channelLabel,
    customerEmail,
    body.data.access_code,
    body.data.authorization_url,
    input.initiatedBy,
    now,
    now,
  );

  return {
    reference: finalRef,
    access_code: body.data.access_code,
    authorization_url: body.data.authorization_url,
    amount: requestedAmount,
    currency,
    channel: channelLabel,
    customer_email: customerEmail,
    invoice_id: invoice.id,
    invoice_number: invoice.invoice_number,
  };
}

export async function chargePaystackMpesa(input: {
  invoiceId: number;
  amount?: number;
  phone: string;
  email?: string;
  initiatedBy: string;
}): Promise<{
  reference: string;
  status: string;
  display_text: string;
  amount: number;
  currency: string;
  invoice_id: number;
  invoice_number: string;
}> {
  const secretKey = getPaystackSecretKey();
  if (!secretKey) {
    throw new Error(
      'Paystack is not configured on the server. Add PAYSTACK_SECRET_KEY in your environment secrets.',
    );
  }

  const settings = getAppSettings();
  if (settings.default_currency !== 'KES') {
    throw new Error('Direct M-Pesa STK Push requires workspace currency to be set to KES.');
  }

  const invoice = db
    .prepare(
      `SELECT i.*, c.name as client_name, c.email as client_email
       FROM invoices i
       JOIN clients c ON c.id = i.client_id
       WHERE i.id = ?`,
    )
    .get(input.invoiceId) as
    | (InvoiceRecord & { client_name: string; client_email: string })
    | undefined;

  if (!invoice) {
    throw new Error('Invoice not found.');
  }
  if (invoice.balance_due <= 0) {
    throw new Error('Invoice is already fully paid.');
  }

  const requestedAmount =
    input.amount !== undefined && Number.isFinite(Number(input.amount))
      ? Number(Number(input.amount).toFixed(2))
      : Number(invoice.balance_due.toFixed(2));

  if (requestedAmount <= 0 || requestedAmount > Number((invoice.balance_due + 0.01).toFixed(2))) {
    throw new Error(
      `Payment amount must be greater than 0 and cannot exceed the balance due (${invoice.balance_due.toFixed(2)}).`,
    );
  }

  const normalizedPhone = normalizeKenyanMpesaPhone(input.phone);
  const customerEmail = String(input.email || invoice.client_email || '')
    .trim()
    .toLowerCase();
  if (!customerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
    throw new Error('A valid customer email address is required.');
  }

  const reference = buildPaystackReference(invoice.invoice_number);
  const response = await fetch('https://api.paystack.co/charge', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email: customerEmail,
      amount: Math.round(requestedAmount * 100),
      currency: 'KES',
      reference,
      mobile_money: {
        phone: normalizedPhone,
        provider: 'mpesa',
      },
      metadata: {
        invoice_id: invoice.id,
        invoice_number: invoice.invoice_number,
        client_id: invoice.client_id,
        client_name: invoice.client_name,
        channel: 'Mobile Money',
      },
    }),
  });

  const body = (await response.json().catch(() => ({}))) as {
    status?: boolean;
    message?: string;
    data?: {
      reference?: string;
      status?: string;
      display_text?: string;
      gateway_response?: string;
    };
  };

  if (!response.ok || !body.status) {
    throw new Error(body.message || `Paystack M-Pesa charge failed (${response.status}).`);
  }

  const finalRef = body.data?.reference || reference;
  const chargeStatus = String(body.data?.status || 'pay_offline');
  const displayText =
    body.data?.display_text ||
    body.data?.gateway_response ||
    `STK push sent to ${normalizedPhone}. Enter your M-Pesa PIN to complete payment.`;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO payment_transactions (reference, provider, invoice_id, client_id, amount, currency, channel, customer_email, access_code, authorization_url, status, gateway_response, paid_at, payment_id, created_by, created_at, updated_at)
     VALUES (?, 'paystack', ?, ?, ?, 'KES', 'Mobile Money', ?, '', '', 'Pending', ?, NULL, NULL, ?, ?, ?)`,
  ).run(
    finalRef,
    invoice.id,
    invoice.client_id,
    requestedAmount,
    customerEmail,
    displayText,
    input.initiatedBy,
    now,
    now,
  );

  return {
    reference: finalRef,
    status: chargeStatus,
    display_text: displayText,
    amount: requestedAmount,
    currency: 'KES',
    invoice_id: invoice.id,
    invoice_number: invoice.invoice_number,
  };
}

interface PaystackVerifiedData {
  reference?: string;
  status?: string;
  amount?: number;
  currency?: string;
  channel?: string;
  gateway_response?: string;
  paid_at?: string;
  metadata?: {
    invoice_id?: number | string;
    invoice_number?: string;
  };
}

export function settlePaystackDataInDb(
  data: PaystackVerifiedData,
  actorName: string,
): {
  status: 'Success' | 'Pending' | 'Failed';
  alreadySettled?: boolean;
  gateway_response: string;
  payment?: PaymentRecord;
  invoice?: InvoiceRecord;
} {
  const reference = String(data.reference || '').trim();
  if (!reference) {
    throw new Error('Transaction reference is missing.');
  }

  const txStatus = String(data.status || '').toLowerCase();
  const gatewayResp = String(data.gateway_response || data.status || '');
  const now = new Date().toISOString();

  if (txStatus !== 'success') {
    const isPending = ['pending', 'ongoing', 'queued', 'pay_offline', 'send_otp'].includes(txStatus);
    const mappedStatus = isPending ? 'Pending' : 'Failed';
    db.prepare(
      `UPDATE payment_transactions
       SET status = ?, gateway_response = ?, updated_at = ?
       WHERE reference = ? AND status != 'Success'`,
    ).run(mappedStatus, gatewayResp, now, reference);
    return {
      status: mappedStatus,
      gateway_response: gatewayResp,
    };
  }

  let broadcastPayload: { payment: PaymentRecord; invoice: InvoiceRecord } | null = null;

  const outcome = runInTransaction(() => {
    const existingPayment = db
      .prepare(
        `SELECT p.*, i.invoice_number, c.name as client_name
         FROM payments p
         JOIN invoices i ON i.id = p.invoice_id
         JOIN clients c ON c.id = p.client_id
         WHERE p.reference = ? LIMIT 1`,
      )
      .get(reference) as unknown as PaymentRecord | undefined;

    const existingTx = db
      .prepare('SELECT * FROM payment_transactions WHERE reference = ? LIMIT 1')
      .get(reference) as unknown as PaystackTransactionRecord | undefined;

    if (existingPayment) {
      const inv = db
        .prepare('SELECT * FROM invoices WHERE id = ?')
        .get(existingPayment.invoice_id) as unknown as InvoiceRecord;
      if (existingTx && existingTx.status !== 'Success') {
        db.prepare(
          `UPDATE payment_transactions
           SET status = 'Success', payment_id = ?, gateway_response = ?, paid_at = COALESCE(paid_at, ?), updated_at = ?
           WHERE id = ?`,
        ).run(existingPayment.id, gatewayResp || 'Approved', data.paid_at || now, now, existingTx.id);
      }
      return {
        status: 'Success' as const,
        alreadySettled: true,
        gateway_response: gatewayResp || 'Payment already recorded',
        payment: existingPayment,
        invoice: inv,
      };
    }

    const invoiceId = existingTx?.invoice_id || Number(data.metadata?.invoice_id || 0);
    if (!invoiceId) {
      throw new Error(`No invoice linked to Paystack reference ${reference}.`);
    }

    const paidAmount = Number((Number(data.amount || 0) / 100).toFixed(2));
    if (!Number.isFinite(paidAmount) || paidAmount <= 0) {
      throw new Error('Verified Paystack transaction amount is invalid.');
    }

    const settings = getAppSettings();
    const expectedCurrency = (existingTx?.currency || settings.default_currency).toUpperCase();
    const actualCurrency = String(data.currency || expectedCurrency).toUpperCase();
    if (actualCurrency !== expectedCurrency) {
      throw new Error(
        `Paystack currency mismatch: expected ${expectedCurrency}, received ${actualCurrency}.`,
      );
    }

    if (existingTx && paidAmount + 0.01 < existingTx.amount) {
      throw new Error(
        `Paystack paid amount (${paidAmount}) is less than initialized amount (${existingTx.amount}).`,
      );
    }

    const method = mapPaystackChannelToPaymentMethod(data.channel);
    const settled = insertPaymentAndUpdateInvoiceInTx({
      invoiceId,
      method,
      reference,
      amount: paidAmount,
      paymentDate: (data.paid_at || now).slice(0, 10),
      notes: `Paystack (${String(data.channel || 'online')}) · ${gatewayResp || 'Approved'}`,
      recordedBy: actorName,
    });

    if (existingTx) {
      db.prepare(
        `UPDATE payment_transactions
         SET status = 'Success', gateway_response = ?, paid_at = ?, payment_id = ?, updated_at = ?
         WHERE id = ?`,
      ).run(gatewayResp || 'Approved', data.paid_at || now, settled.payment.id, now, existingTx.id);
    } else {
      db.prepare(
        `INSERT INTO payment_transactions (reference, provider, invoice_id, client_id, amount, currency, channel, customer_email, access_code, authorization_url, status, gateway_response, paid_at, payment_id, created_by, created_at, updated_at)
         VALUES (?, 'paystack', ?, ?, ?, ?, ?, '', '', '', 'Success', ?, ?, ?, ?, ?, ?)`,
      ).run(
        reference,
        settled.invoice.id,
        settled.invoice.client_id,
        paidAmount,
        actualCurrency,
        String(data.channel || 'online'),
        gatewayResp || 'Approved',
        data.paid_at || now,
        settled.payment.id,
        actorName,
        now,
        now,
      );
    }

    broadcastPayload = settled;
    return {
      status: 'Success' as const,
      alreadySettled: false,
      gateway_response: gatewayResp || 'Approved',
      payment: settled.payment,
      invoice: settled.invoice,
    };
  });

  if (broadcastPayload) {
    const bp = broadcastPayload as { payment: PaymentRecord; invoice: InvoiceRecord };
    broadcastEvent(
      'payment:recorded',
      {
        paymentId: bp.payment.id,
        invoiceId: bp.invoice.id,
        status: bp.invoice.status,
        balanceDue: bp.invoice.balance_due,
      },
      bp.invoice.client_id,
    );
    void sendPaymentReceiptEmail({
      paymentId: bp.payment.id,
      invoiceId: bp.invoice.id,
    }).catch(() => {});
  }

  return outcome;
}

export async function verifyAndSettlePaystackTransaction(
  reference: string,
  actorName: string,
): Promise<{
  status: 'Success' | 'Pending' | 'Failed';
  alreadySettled?: boolean;
  gateway_response: string;
  payment?: PaymentRecord;
  invoice?: InvoiceRecord;
}> {
  const cleanRef = reference.trim();
  if (!/^[A-Za-z0-9._-]{4,120}$/.test(cleanRef)) {
    throw new Error('Invalid Paystack transaction reference format.');
  }

  const secretKey = getPaystackSecretKey();
  if (!secretKey) {
    throw new Error('Paystack is not configured on the server (PAYSTACK_SECRET_KEY missing).');
  }

  const response = await fetch(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(cleanRef)}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${secretKey}`,
      },
    },
  );

  const body = (await response.json().catch(() => ({}))) as {
    status?: boolean;
    message?: string;
    data?: PaystackVerifiedData;
  };

  if (!response.ok || !body.status || !body.data) {
    throw new Error(body.message || `Paystack verification failed (${response.status}).`);
  }

  return settlePaystackDataInDb(body.data, actorName);
}

export async function handlePaystackWebhookEvent(
  rawBody: string,
  signatureHeader: string,
): Promise<{
  ok: boolean;
  ignored?: boolean;
  event: string;
  status?: string;
}> {
  if (!verifyPaystackWebhookSignature(rawBody, signatureHeader)) {
    const err = new Error('Invalid Paystack webhook signature.') as Error & { statusCode?: number };
    err.statusCode = 401;
    throw err;
  }

  const parsed = JSON.parse(rawBody || '{}') as {
    event?: string;
    data?: PaystackVerifiedData;
  };
  const eventName = String(parsed.event || 'unknown');

  if (eventName !== 'charge.success' || !parsed.data?.reference) {
    return { ok: true, ignored: true, event: eventName };
  }

  try {
    const verified = await verifyAndSettlePaystackTransaction(
      String(parsed.data.reference),
      'Paystack Webhook',
    );
    return { ok: true, event: eventName, status: verified.status };
  } catch {
    // Fallback to HMAC-SHA512 verified webhook payload if outbound verify API is momentarily unreachable
    const settled = settlePaystackDataInDb(parsed.data, 'Paystack Webhook');
    return { ok: true, event: eventName, status: settled.status };
  }
}

export function listPaystackTransactions(clientIdFilter?: number | null): PaystackTransactionRecord[] {
  if (clientIdFilter) {
    return db
      .prepare(
        `SELECT pt.*, i.invoice_number, c.name as client_name
         FROM payment_transactions pt
         JOIN invoices i ON i.id = pt.invoice_id
         JOIN clients c ON c.id = pt.client_id
         WHERE pt.client_id = ?
         ORDER BY pt.id DESC LIMIT 100`,
      )
      .all(clientIdFilter) as unknown as PaystackTransactionRecord[];
  }
  return db
    .prepare(
      `SELECT pt.*, i.invoice_number, c.name as client_name
       FROM payment_transactions pt
       JOIN invoices i ON i.id = pt.invoice_id
       JOIN clients c ON c.id = pt.client_id
       ORDER BY pt.id DESC LIMIT 100`,
    )
    .all() as unknown as PaystackTransactionRecord[];
}

export function createGatewayPaymentSession(invoiceId: number, channel: string) {
  const invoice = db
    .prepare(
      `SELECT i.*, c.name as client_name, c.email as client_email
       FROM invoices i
       JOIN clients c ON c.id = i.client_id
       WHERE i.id = ?`,
    )
    .get(invoiceId) as unknown as (InvoiceRecord & { client_name: string; client_email: string }) | undefined;

  if (!invoice) {
    throw new Error('Invoice not found.');
  }
  if (invoice.balance_due <= 0) {
    throw new Error('Invoice is already fully settled.');
  }

  const paystack = getPaystackConfigStatus();
  const sessionRef = buildPaystackReference(invoice.invoice_number);

  return {
    sessionRef,
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoice_number,
    amountDue: invoice.balance_due,
    channel,
    gatewayConfigured: paystack.configured,
    paystackMode: paystack.mode,
    clientEmail: invoice.client_email,
    webhookEndpoint: paystack.webhook_url,
  };
}

export function verifyManualMpesaDeposit(input: {
  invoiceId: number;
  mpesaCode: string;
  amount?: number;
  phone?: string;
  pendingTransactionId?: number | null;
  notes?: string;
  actorName: string;
}): {
  alreadySettled: boolean;
  matchedPending: boolean;
  payment: PaymentRecord;
  invoice: InvoiceRecord;
} {
  const mpesaCode = String(input.mpesaCode || '')
    .trim()
    .toUpperCase();
  if (!/^[A-Z0-9._-]{6,64}$/.test(mpesaCode)) {
    throw new Error(
      'Enter a valid M-Pesa confirmation code (6–64 letters or numbers, e.g. SJK84L2M9P).',
    );
  }

  const rawPhone = String(input.phone || '').trim();
  const normalizedPhone = rawPhone ? normalizeKenyanMpesaPhone(rawPhone) : '';
  const extraNotes = String(input.notes || '').trim();

  const outcome = runInTransaction(() => {
    const invoice = db
      .prepare(
        `SELECT i.*, c.email as client_email
         FROM invoices i
         JOIN clients c ON c.id = i.client_id
         WHERE i.id = ?`,
      )
      .get(input.invoiceId) as unknown as (InvoiceRecord & { client_email: string }) | undefined;

    if (!invoice) {
      const err = new Error('Invoice not found.') as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }

    const existingPayment = db
      .prepare(
        `SELECT p.*, i.invoice_number, c.name as client_name
         FROM payments p
         JOIN invoices i ON i.id = p.invoice_id
         JOIN clients c ON c.id = p.client_id
         WHERE UPPER(p.reference) = ?
         LIMIT 1`,
      )
      .get(mpesaCode) as unknown as PaymentRecord | undefined;

    if (existingPayment) {
      if (existingPayment.invoice_id !== invoice.id) {
        const err = new Error(
          `M-Pesa confirmation code ${mpesaCode} is already matched to invoice ${existingPayment.invoice_number || `#${existingPayment.invoice_id}`}.`,
        ) as Error & { statusCode?: number };
        err.statusCode = 409;
        throw err;
      }
      return {
        alreadySettled: true,
        matchedPending: false,
        payment: existingPayment,
        invoice,
      };
    }

    if (invoice.balance_due <= 0) {
      throw new Error('Invoice is already fully paid.');
    }

    let pendingTx: PaystackTransactionRecord | undefined;
    if (input.pendingTransactionId) {
      pendingTx = db
        .prepare('SELECT * FROM payment_transactions WHERE id = ? LIMIT 1')
        .get(Number(input.pendingTransactionId)) as unknown as
        | PaystackTransactionRecord
        | undefined;
      if (!pendingTx || pendingTx.invoice_id !== invoice.id) {
        throw new Error('Selected pending M-Pesa deposit does not belong to this invoice.');
      }
      if (pendingTx.status !== 'Pending') {
        throw new Error('Selected M-Pesa transaction is no longer pending.');
      }
    } else {
      pendingTx = db
        .prepare(
          `SELECT * FROM payment_transactions
           WHERE invoice_id = ? AND UPPER(reference) = ? AND status = 'Pending'
           LIMIT 1`,
        )
        .get(invoice.id, mpesaCode) as unknown as PaystackTransactionRecord | undefined;
    }

    const settings = getAppSettings();
    const depositAmount =
      input.amount !== undefined && Number.isFinite(Number(input.amount))
        ? Number(Number(input.amount).toFixed(2))
        : pendingTx
          ? Number(pendingTx.amount.toFixed(2))
          : Number(invoice.balance_due.toFixed(2));

    if (
      !Number.isFinite(depositAmount) ||
      depositAmount <= 0 ||
      depositAmount > Number((invoice.balance_due + 0.01).toFixed(2))
    ) {
      throw new Error(
        `Verified deposit amount must be greater than 0 and cannot exceed the balance due (${invoice.balance_due.toFixed(2)}).`,
      );
    }

    const noteParts = [
      `Verified M-Pesa code ${mpesaCode}`,
      normalizedPhone ? `from ${normalizedPhone}` : '',
      pendingTx ? `(matched pending ${pendingTx.reference})` : '',
      extraNotes ? `· ${extraNotes}` : '',
    ].filter(Boolean);

    const settled = insertPaymentAndUpdateInvoiceInTx({
      invoiceId: invoice.id,
      method: 'Mobile Money',
      reference: mpesaCode,
      amount: depositAmount,
      notes: noteParts.join(' '),
      recordedBy: input.actorName,
    });

    const now = new Date().toISOString();
    const gatewayResponse = `Manually verified M-Pesa code ${mpesaCode}${normalizedPhone ? ` (${normalizedPhone})` : ''}`;

    if (pendingTx) {
      db.prepare(
        `UPDATE payment_transactions
         SET status = 'Success', gateway_response = ?, paid_at = ?, payment_id = ?, updated_at = ?
         WHERE id = ?`,
      ).run(gatewayResponse, now, settled.payment.id, now, pendingTx.id);
    } else {
      const existingTxByCode = db
        .prepare('SELECT id FROM payment_transactions WHERE UPPER(reference) = ? LIMIT 1')
        .get(mpesaCode) as { id: number } | undefined;

      if (existingTxByCode) {
        db.prepare(
          `UPDATE payment_transactions
           SET status = 'Success', gateway_response = ?, paid_at = ?, payment_id = ?, updated_at = ?
           WHERE id = ?`,
        ).run(gatewayResponse, now, settled.payment.id, now, existingTxByCode.id);
      } else {
        db.prepare(
          `INSERT INTO payment_transactions (reference, provider, invoice_id, client_id, amount, currency, channel, customer_email, access_code, authorization_url, status, gateway_response, paid_at, payment_id, created_by, created_at, updated_at)
           VALUES (?, 'mpesa_manual', ?, ?, ?, ?, 'Mobile Money', ?, '', '', 'Success', ?, ?, ?, ?, ?, ?)`,
        ).run(
          mpesaCode,
          settled.invoice.id,
          settled.invoice.client_id,
          depositAmount,
          settings.default_currency || 'KES',
          invoice.client_email || '',
          gatewayResponse,
          now,
          settled.payment.id,
          input.actorName,
          now,
          now,
        );
      }
    }

    return {
      alreadySettled: false,
      matchedPending: Boolean(pendingTx),
      payment: settled.payment,
      invoice: settled.invoice,
    };
  });

  if (!outcome.alreadySettled) {
    broadcastEvent(
      'payment:recorded',
      {
        paymentId: outcome.payment.id,
        invoiceId: outcome.invoice.id,
        status: outcome.invoice.status,
        balanceDue: outcome.invoice.balance_due,
      },
      outcome.invoice.client_id,
    );
    void sendPaymentReceiptEmail({
      paymentId: outcome.payment.id,
      invoiceId: outcome.invoice.id,
    }).catch(() => {});
  }

  return outcome;
}

