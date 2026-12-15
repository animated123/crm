import crypto from 'node:crypto';
import { db, runInTransaction } from '../db.ts';
import { broadcastEvent } from '../realtime.ts';
import type { InvoiceRecord, PaymentRecord } from '../../shared/types.ts';

export interface RecordPaymentInput {
  invoiceId: number;
  method: 'Bank Transfer' | 'Mobile Money' | 'Card Gateway' | 'Cash';
  reference: string;
  amount: number;
  paymentDate?: string;
  notes?: string;
  recordedBy: string;
}

export function recordPaymentAndUpdateInvoice(input: RecordPaymentInput): {
  payment: PaymentRecord;
  invoice: InvoiceRecord;
} {
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new Error('Payment amount must be greater than zero.');
  }

  return runInTransaction(() => {
    const invoice = db
      .prepare('SELECT * FROM invoices WHERE id = ?')
      .get(input.invoiceId) as unknown as InvoiceRecord | undefined;

    if (!invoice) {
      throw new Error('Invoice not found.');
    }

    const existingCount = (
      db.prepare('SELECT COUNT(*) as cnt FROM payments').get() as { cnt: number }
    ).cnt;
    const receiptNumber = `RCP-2026-${String(501 + existingCount).padStart(3, '0')}`;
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

    broadcastEvent(
      'payment:recorded',
      {
        paymentId: payment.id,
        invoiceId: invoice.id,
        status: updatedInvoice.status,
        balanceDue: updatedInvoice.balance_due,
      },
      invoice.client_id,
    );

    return { payment, invoice: updatedInvoice };
  });
}

export function verifyPaymentWebhookSignature(rawPayload: string, signatureHeader: string): boolean {
  const secret = process.env.PAYMENT_WEBHOOK_SECRET?.trim();
  if (!secret) {
    // Allow internal sandbox simulation when no external gateway webhook secret is set yet
    return true;
  }
  if (!signatureHeader) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawPayload).digest('hex');
  const sigClean = signatureHeader.replace(/^sha256=/, '').trim();
  const a = Buffer.from(sigClean, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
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

  const gatewayConfigured = Boolean(process.env.PAYMENT_GATEWAY_KEY?.trim());
  const sessionRef = `GW-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  return {
    sessionRef,
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoice_number,
    amountDue: invoice.balance_due,
    channel,
    gatewayConfigured,
    clientEmail: invoice.client_email,
    webhookEndpoint: '/api/payments/webhook',
  };
}
