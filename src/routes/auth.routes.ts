import { Router } from "express";
import {
  register,
  verifyEmail,
  resendVerificationEmail,
  login,
  refresh,
  logout,
  requestPasswordReset,
  resetPassword,
} from "../controllers/auth.controller";
import { loginRateLimiter, otpResendRateLimiter } from "../middleware/rateLimit";

export const authRouter = Router();

authRouter.post("/auth/register", register);
authRouter.post("/auth/verify-email", verifyEmail);
authRouter.post("/auth/resend-verification", otpResendRateLimiter, resendVerificationEmail);
authRouter.post("/auth/login", loginRateLimiter, login);
authRouter.post("/auth/refresh", refresh);
authRouter.post("/auth/logout", logout);
authRouter.post("/auth/password-reset/request", requestPasswordReset);
authRouter.post("/auth/password-reset/confirm", resetPassword);
