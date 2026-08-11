import { Router } from "express";
import express from "express";
import { handleStripeWebhook } from "../controllers/stripeWebhook.controller";

export const webhookRouter = Router();

// Raw body required for Stripe signature verification — must NOT go through express.json()
webhookRouter.post("/webhooks/stripe", express.raw({ type: "application/json" }), handleStripeWebhook);
