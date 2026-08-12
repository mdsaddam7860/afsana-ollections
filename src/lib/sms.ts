import twilio from "twilio";
import { logger } from "./logger";

const FROM = process.env.TWILIO_FROM_NUMBER;
const client =
  process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN
    ? twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
    : null;

/**
 * Sends an SMS via Twilio. If TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN aren't set
 * (local/dev by default), logs instead of sending, so development never
 * requires a real Twilio account. Mirrors lib/email.ts's fallback behavior
 * and its choice not to throw on a real send failure — an OTP that fails to
 * deliver shouldn't 500 the request that triggered it; the caller just won't
 * get a working code and can request a resend.
 */
async function sendSms(to: string, body: string): Promise<void> {
  if (!client || !FROM) {
    logger.info({ to }, "TWILIO credentials not set — logging SMS instead of sending");
    return;
  }
  try {
    await client.messages.create({ from: FROM, to, body });
  } catch (err) {
    logger.error({ err, to }, "Failed to send SMS");
  }
}

export async function sendPhoneOtpSms(to: string, otp: string): Promise<void> {
  await sendSms(to, `Your verification code is ${otp}. It expires in 10 minutes.`);
}
