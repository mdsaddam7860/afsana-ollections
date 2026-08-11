import { Resend } from "resend";
import { logger } from "./logger";

const FROM = process.env.EMAIL_FROM || "orders@example.com";
const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

/**
 * Sends an email via Resend. If RESEND_API_KEY isn't set (local/dev by
 * default — see .env.example), logs the email instead of sending it, so
 * development never requires a real provider account. In production this
 * should always have a key configured; if a real send fails, we log the
 * error but deliberately don't throw — a failed confirmation/notification
 * email shouldn't roll back or fail the request that triggered it (e.g. an
 * order that already succeeded shouldn't 500 just because the receipt email
 * bounced).
 */
async function sendEmail(to: string, subject: string, html: string): Promise<void> {
  if (!resend) {
    logger.info({ to, subject }, "RESEND_API_KEY not set — logging email instead of sending");
    return;
  }
  try {
    await resend.emails.send({ from: FROM, to, subject, html });
  } catch (err) {
    logger.error({ err, to, subject }, "Failed to send email");
  }
}

export async function sendVerificationOtpEmail(to: string, otp: string): Promise<void> {
  await sendEmail(
    to,
    "Verify your email",
    `<p>Your verification code is:</p><h2 style="letter-spacing:4px">${otp}</h2><p>This code expires in 15 minutes.</p>`
  );
}

export async function sendPasswordResetEmail(to: string, resetUrl: string): Promise<void> {
  await sendEmail(
    to,
    "Reset your password",
    `<p>We received a request to reset your password.</p><p><a href="${resetUrl}">Click here to reset your password</a></p><p>This link expires in 1 hour. If you didn't request this, you can ignore this email.</p>`
  );
}

export async function sendOrderConfirmationEmail(to: string, orderId: string, totalCents: number, currency: string): Promise<void> {
  const total = (totalCents / 100).toFixed(2);
  await sendEmail(
    to,
    `Order confirmed — #${orderId.slice(0, 8)}`,
    `<p>Thanks for your order! We've received your payment of <strong>${currency.toUpperCase()} ${total}</strong>.</p><p>Order reference: ${orderId}</p><p>We'll email you again once it ships.</p>`
  );
}

export async function sendOrderStatusUpdateEmail(to: string, orderId: string, status: string): Promise<void> {
  await sendEmail(
    to,
    `Order update — #${orderId.slice(0, 8)}`,
    `<p>Your order status has changed to: <strong>${status}</strong>.</p><p>Order reference: ${orderId}</p>`
  );
}

export async function sendPaymentFailedEmail(to: string, orderId: string): Promise<void> {
  await sendEmail(
    to,
    `Payment failed — #${orderId.slice(0, 8)}`,
    `<p>We weren't able to process payment for your order.</p><p>Order reference: ${orderId}</p><p>Please try again or use a different payment method.</p>`
  );
}
