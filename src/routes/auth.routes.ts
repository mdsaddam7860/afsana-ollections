import { Router } from "express";
import {
  register,
  verifyEmail,
  resendVerificationEmail,
  sendPhoneOtp,
  verifyPhoneOtp,
  login,
  refresh,
  logout,
  requestPasswordReset,
  resetPassword,
} from "../controllers/auth.controller";
import { loginRateLimiter, otpResendRateLimiter, phoneOtpRateLimiter } from "../middleware/rateLimit";
import { requireAuth } from "../middleware/auth";

export const authRouter = Router();

authRouter.post("/auth/register", register);
authRouter.post("/auth/verify-email", verifyEmail);
authRouter.post("/auth/resend-verification", otpResendRateLimiter, resendVerificationEmail);
authRouter.post("/auth/phone/send-otp", requireAuth, phoneOtpRateLimiter, sendPhoneOtp);
authRouter.post("/auth/phone/verify-otp", requireAuth, verifyPhoneOtp);
authRouter.post("/auth/login", loginRateLimiter, login);
authRouter.post("/auth/refresh", refresh);
authRouter.post("/auth/logout", logout);
authRouter.post("/auth/password-reset/request", requestPasswordReset);
// Alias — same handler, more conventional endpoint name for frontends that
// expect /auth/forgot-password rather than /auth/password-reset/request.
authRouter.post("/auth/forgot-password", requestPasswordReset);
authRouter.post("/auth/password-reset/confirm", resetPassword);

