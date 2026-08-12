import { OpenAPIRegistry, OpenApiGeneratorV3, extendZodWithOpenApi } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";

// Must run before any schema below is registered — adds the .openapi()
// method to every Zod type. This intentionally reuses the SAME schema
// objects already used for runtime request validation elsewhere in the app
// (imported below), rather than maintaining a second, parallel definition
// that could silently drift out of sync with what the API actually accepts.
extendZodWithOpenApi(z);

import { registerSchema, loginSchema, refreshSchema, resendVerificationSchema } from "../schemas/auth.schema";
import { createAddressSchema, updateProfileSchema } from "../schemas/user.schema";
import { orderAddressSchema } from "../schemas/orderAddress.schema";
import { createCategorySchema } from "../schemas/category.schema";
import { validateDiscountSchema } from "../schemas/discount.schema";
import { createReviewSchema } from "../schemas/review.schema";

// productListQuerySchema (in product.schema.ts) is wrapped in .refine()
// (ZodEffects), but registerPath's `query` option requires a plain
// ZodObject — this local subset mirrors its fields for documentation
// purposes without the cross-field refinement (irrelevant for describing shape).
const productListQueryDocSchema = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  category: z.string().optional(),
  color: z.string().optional(),
  size: z.string().optional(),
  price_min: z.coerce.number().optional(),
  price_max: z.coerce.number().optional(),
  in_stock: z.coerce.boolean().optional(),
  search_query: z.string().optional(),
  sort: z.enum(["price_asc", "price_desc", "newest", "best_selling"]).default("newest"),
});

const registry = new OpenAPIRegistry();

const bearerAuth = registry.registerComponent("securitySchemes", "bearerAuth", {
  type: "http",
  scheme: "bearer",
  bearerFormat: "JWT",
});

const successEnvelope = <T extends z.ZodTypeAny>(dataSchema: T) =>
  z.object({ success: z.literal(true), data: dataSchema });

const errorEnvelope = z.object({
  success: z.literal(false),
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.array(z.object({ field: z.string().optional(), message: z.string() })),
  }),
});

const errorResponses = {
  400: { description: "Validation error", content: { "application/json": { schema: errorEnvelope } } },
  401: { description: "Unauthorized", content: { "application/json": { schema: errorEnvelope } } },
  403: { description: "Forbidden", content: { "application/json": { schema: errorEnvelope } } },
  404: { description: "Not found", content: { "application/json": { schema: errorEnvelope } } },
  409: { description: "Conflict", content: { "application/json": { schema: errorEnvelope } } },
};

// ---------- Health ----------
registry.registerPath({
  method: "get",
  path: "/health",
  summary: "Liveness/readiness check — DB and Redis connectivity",
  responses: {
    200: {
      description: "Healthy",
      content: { "application/json": { schema: successEnvelope(z.object({ db: z.string(), redis: z.string() })) } },
    },
  },
});

// ---------- Auth ----------
registry.registerPath({
  method: "post",
  path: "/auth/register",
  summary: "Register a new customer account",
  request: { body: { content: { "application/json": { schema: registerSchema } } } },
  responses: {
    201: { description: "Account created, verification code sent", content: { "application/json": { schema: successEnvelope(z.object({ id: z.string(), email: z.string(), message: z.string() })) } } },
    ...errorResponses,
  },
});

registry.registerPath({
  method: "post",
  path: "/auth/resend-verification",
  summary: "Resend the email verification OTP (rate-limited, generic response either way)",
  request: { body: { content: { "application/json": { schema: resendVerificationSchema } } } },
  responses: { 200: { description: "Generic success message", content: { "application/json": { schema: successEnvelope(z.object({ message: z.string() })) } } } },
});

registry.registerPath({
  method: "post",
  path: "/auth/phone/send-otp",
  summary: "Send a 6-digit SMS OTP to verify the caller's phone number (10 min expiry). Requires login — verifies THIS account's number, not an anonymous one.",
  security: [{ [bearerAuth.name]: [] }],
  request: { body: { content: { "application/json": { schema: z.object({ phone: z.string() }) } } } },
  responses: { 200: { description: "Code sent" }, ...errorResponses },
});

registry.registerPath({
  method: "post",
  path: "/auth/phone/verify-otp",
  summary: "Verify the phone OTP — on success, saves the phone number and sets phoneVerified: true atomically",
  security: [{ [bearerAuth.name]: [] }],
  request: { body: { content: { "application/json": { schema: z.object({ phone: z.string(), otp: z.string().length(6) }) } } } },
  responses: { 200: { description: "Phone verified" }, ...errorResponses },
});

registry.registerPath({
  method: "post",
  path: "/auth/login",
  summary: "Log in and receive an access + refresh token",
  request: { body: { content: { "application/json": { schema: loginSchema } } } },
  responses: {
    200: { description: "Logged in", content: { "application/json": { schema: successEnvelope(z.object({ accessToken: z.string(), refreshToken: z.string(), user: z.object({ id: z.string(), email: z.string(), role: z.string() }) })) } } },
    ...errorResponses,
  },
});

registry.registerPath({
  method: "post",
  path: "/auth/refresh",
  summary: "Rotate refresh token — issues a new access + refresh token pair, revokes the old refresh token",
  request: { body: { content: { "application/json": { schema: refreshSchema } } } },
  responses: { 200: { description: "New token pair", content: { "application/json": { schema: successEnvelope(z.object({ accessToken: z.string(), refreshToken: z.string() })) } } }, ...errorResponses },
});

registry.registerPath({
  method: "post",
  path: "/auth/logout",
  summary: "Revoke the current refresh token and blacklist the current access token",
  request: { body: { content: { "application/json": { schema: refreshSchema } } } },
  responses: { 200: { description: "Logged out", content: { "application/json": { schema: successEnvelope(z.object({ message: z.string() })) } } } },
});

registry.registerPath({
  method: "post",
  path: "/auth/forgot-password",
  summary: "Request a password reset link (alias of /auth/password-reset/request). Always returns a generic success message to avoid leaking which emails are registered.",
  request: { body: { content: { "application/json": { schema: z.object({ email: z.string().email() }) } } } },
  responses: { 200: { description: "Generic success message", content: { "application/json": { schema: successEnvelope(z.object({ message: z.string() })) } } } },
});

// ---------- Products ----------
registry.registerPath({
  method: "get",
  path: "/products",
  summary: "List active products — cursor pagination, filtering, full-text + trigram search",
  request: { query: productListQueryDocSchema },
  responses: { 200: { description: "Paginated product list", content: { "application/json": { schema: successEnvelope(z.object({ items: z.array(z.record(z.unknown())), nextCursor: z.string().nullable() })) } } } },
});

registry.registerPath({
  method: "get",
  path: "/products/{slug}",
  summary: "Full product detail — variants, reviews, related products",
  request: { params: z.object({ slug: z.string() }) },
  responses: { 200: { description: "Product detail" }, 404: errorResponses[404] },
});

registry.registerPath({
  method: "get",
  path: "/categories",
  summary: "List active categories",
  responses: { 200: { description: "Category list", content: { "application/json": { schema: successEnvelope(z.array(z.object({ id: z.string(), name: z.string(), slug: z.string() }))) } } } },
});

registry.registerPath({
  method: "post",
  path: "/admin/categories",
  summary: "[Admin] Create a category",
  security: [{ [bearerAuth.name]: [] }],
  request: { body: { content: { "application/json": { schema: createCategorySchema } } } },
  responses: { 201: { description: "Created" }, ...errorResponses },
});

// ---------- Cart ----------
registry.registerPath({
  method: "get",
  path: "/cart",
  summary: "Get current cart (guest via cookie session, or authenticated user)",
  responses: { 200: { description: "Cart contents" } },
});

registry.registerPath({
  method: "post",
  path: "/cart/items",
  summary: "Add an item to the cart",
  request: { body: { content: { "application/json": { schema: z.object({ variantId: z.string().uuid(), quantity: z.number().int().min(1).max(50) }) } } } },
  responses: { 201: { description: "Item added" }, ...errorResponses },
});

// ---------- Orders ----------
registry.registerPath({
  method: "post",
  path: "/orders",
  summary: "Checkout — creates an order from the current cart. Requires a verified email.",
  security: [{ [bearerAuth.name]: [] }],
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            shippingAddress: orderAddressSchema,
            billingAddress: orderAddressSchema,
            discountCode: z.string().optional(),
            currency: z.string().length(3).optional(),
            paymentMethod: z.enum(["CARD", "UPI", "COD"]).default("CARD"),
          }),
        },
      },
    },
  },
  responses: {
    201: { description: "Order created", content: { "application/json": { schema: successEnvelope(z.object({ orderId: z.string(), clientSecret: z.string().nullable(), totalAmount: z.number() })) } } },
    ...errorResponses,
    403: { description: "Forbidden — email not verified, or another permission error", content: { "application/json": { schema: errorEnvelope } } },
  },
});

registry.registerPath({
  method: "get",
  path: "/orders",
  summary: "List the current user's orders",
  security: [{ [bearerAuth.name]: [] }],
  responses: { 200: { description: "Order list" }, 401: errorResponses[401] },
});

registry.registerPath({
  method: "get",
  path: "/admin/orders",
  summary: "[Admin] List all orders, optional ?status= filter",
  security: [{ [bearerAuth.name]: [] }],
  request: { query: z.object({ page: z.coerce.number().optional(), pageSize: z.coerce.number().optional(), status: z.string().optional() }) },
  responses: { 200: { description: "Order list" }, 403: errorResponses[403] },
});

registry.registerPath({
  method: "post",
  path: "/orders/{id}/return",
  summary: "Request a return on a DELIVERED order — does NOT refund/restock yet, awaits admin decision",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ id: z.string() }), body: { content: { "application/json": { schema: z.object({ reason: z.string().optional() }) } } } },
  responses: { 200: { description: "Return requested" }, ...errorResponses },
});

registry.registerPath({
  method: "post",
  path: "/admin/orders/{id}/return/approve",
  summary: "[Admin] Approve a pending return — refunds via Stripe AND restocks inventory together",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: { description: "Return approved, refunded, restocked" }, ...errorResponses },
});

registry.registerPath({
  method: "post",
  path: "/admin/orders/{id}/return/reject",
  summary: "[Admin] Reject a pending return — no refund, no stock change",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ id: z.string() }), body: { content: { "application/json": { schema: z.object({ reason: z.string().optional() }) } } } },
  responses: { 200: { description: "Return rejected" }, ...errorResponses },
});

registry.registerPath({
  method: "patch",
  path: "/admin/orders/{id}/status",
  summary: "[Admin] Update order status — only PROCESSING, SHIPPED, or DELIVERED are valid here (cancel/return have their own endpoints). Triggers a status-update email.",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ id: z.string() }), body: { content: { "application/json": { schema: z.object({ status: z.enum(["PROCESSING", "SHIPPED", "DELIVERED"]) }) } } } },
  responses: { 200: { description: "Status updated" }, ...errorResponses },
});

// ---------- Discounts ----------
registry.registerPath({
  method: "post",
  path: "/discounts/validate",
  summary: "Preview a discount code against a cart subtotal before checkout",
  security: [{ [bearerAuth.name]: [] }],
  request: { body: { content: { "application/json": { schema: validateDiscountSchema } } } },
  responses: { 200: { description: "Discount preview" }, ...errorResponses },
});

// ---------- Reviews ----------
registry.registerPath({
  method: "post",
  path: "/products/{id}/reviews",
  summary: "Create a review — isVerifiedPurchase is auto-detected server-side, never client-supplied",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ id: z.string() }), body: { content: { "application/json": { schema: createReviewSchema } } } },
  responses: { 201: { description: "Review created" }, ...errorResponses },
});

registry.registerPath({
  method: "get",
  path: "/products/{id}/reviews",
  summary: "List reviews for a product, paginated, with average rating",
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: { description: "Review list" } },
});

// ---------- Users & Addresses ----------
registry.registerPath({
  method: "get",
  path: "/users/me",
  summary: "Get the current user's profile",
  security: [{ [bearerAuth.name]: [] }],
  responses: { 200: { description: "Profile" }, 401: errorResponses[401] },
});

registry.registerPath({
  method: "patch",
  path: "/users/me",
  summary: "Update the current user's profile (email, name, phone)",
  security: [{ [bearerAuth.name]: [] }],
  request: { body: { content: { "application/json": { schema: updateProfileSchema } } } },
  responses: { 200: { description: "Updated profile" }, ...errorResponses },
});

registry.registerPath({
  method: "post",
  path: "/users/me/addresses",
  summary: "Create an address — fullName and phone are required (needed to actually ship a parcel)",
  security: [{ [bearerAuth.name]: [] }],
  request: { body: { content: { "application/json": { schema: createAddressSchema } } } },
  responses: { 201: { description: "Address created" }, ...errorResponses },
});

registry.registerPath({
  method: "patch",
  path: "/users/me/addresses/{id}",
  summary: "Update an address (only the caller's own — a stranger's id 404s, not 403)",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ id: z.string() }), body: { content: { "application/json": { schema: createAddressSchema.partial() } } } },
  responses: { 200: { description: "Updated address" }, ...errorResponses },
});

registry.registerPath({
  method: "delete",
  path: "/users/me/addresses/{id}",
  summary: "Delete an address — if it was the default, the most recent remaining address of the same type is auto-promoted",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: { description: "Deleted" }, ...errorResponses },
});

// ---------- Admin products (list/create/update/delete/inventory) ----------
registry.registerPath({
  method: "get",
  path: "/admin/products",
  summary: "[Admin] List products — includes DRAFT/ARCHIVED, unlike the public list. Optional ?status= filter",
  security: [{ [bearerAuth.name]: [] }],
  request: { query: z.object({ cursor: z.string().uuid().optional(), limit: z.coerce.number().optional(), status: z.enum(["DRAFT", "ACTIVE", "ARCHIVED"]).optional() }) },
  responses: { 200: { description: "Product list" }, 403: errorResponses[403] },
});

registry.registerPath({
  method: "post",
  path: "/admin/products",
  summary: "[Admin] Create a product, optionally with inline variants",
  security: [{ [bearerAuth.name]: [] }],
  responses: { 201: { description: "Created" }, ...errorResponses },
});

registry.registerPath({
  method: "patch",
  path: "/admin/products/{id}",
  summary: "[Admin] Update a product — name/description/basePrice/categoryId/status/images/tags. This is how the frontend pushes final image URLs after the Cloudinary upload flow completes.",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: { description: "Updated" }, ...errorResponses },
});

registry.registerPath({
  method: "delete",
  path: "/admin/products/{id}",
  summary: "[Admin] Soft-delete a product (deletedAt set, status ARCHIVED) — order history referencing it stays intact",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: { description: "Deleted" }, ...errorResponses },
});

registry.registerPath({
  method: "patch",
  path: "/admin/products/{id}/inventory",
  summary: "[Admin] Bulk stock update for one or more variants of a product, audit-logged per variant",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: { description: "Updated" }, ...errorResponses },
});

// ---------- Media ----------
registry.registerPath({
  method: "post",
  path: "/admin/upload/sign",
  summary: "[Admin] Get a signed Cloudinary direct-upload payload — the API secret itself never leaves the server",
  security: [{ [bearerAuth.name]: [] }],
  responses: { 200: { description: "Signed upload params" }, 403: errorResponses[403] },
});

registry.registerPath({
  method: "post",
  path: "/admin/upload/confirm",
  summary: "[Admin] Confirm a completed Cloudinary upload and persist a Media row — verifies the asset actually exists via Cloudinary's Admin API first",
  security: [{ [bearerAuth.name]: [] }],
  request: { body: { content: { "application/json": { schema: z.object({ publicId: z.string(), productId: z.string().uuid().optional(), variantId: z.string().uuid().optional() }) } } } },
  responses: { 201: { description: "Media created" }, ...errorResponses },
});

registry.registerPath({
  method: "delete",
  path: "/admin/media/{id}",
  summary: "[Admin] Delete a Media row and its Cloudinary asset",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: { description: "Deleted" }, ...errorResponses },
});

// ---------- Admin discounts (full CRUD) ----------
registry.registerPath({
  method: "get",
  path: "/admin/discounts",
  summary: "[Admin] List discount codes, paginated",
  security: [{ [bearerAuth.name]: [] }],
  responses: { 200: { description: "Discount list" }, 403: errorResponses[403] },
});

registry.registerPath({
  method: "get",
  path: "/admin/discounts/{id}",
  summary: "[Admin] Get one discount code",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: { description: "Discount code" }, 404: errorResponses[404] },
});

registry.registerPath({
  method: "patch",
  path: "/admin/discounts/{id}",
  summary: "[Admin] Update a discount code",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: { description: "Updated" }, ...errorResponses },
});

registry.registerPath({
  method: "delete",
  path: "/admin/discounts/{id}",
  summary: "[Admin] Soft-disable a discount code (isActive: false) — not a hard delete, past redemptions stay intact",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: { description: "Deactivated" }, 404: errorResponses[404] },
});

// ---------- Payments ----------
registry.registerPath({
  method: "post",
  path: "/payments/create-intent",
  summary: "Retry endpoint — creates a PaymentIntent for a PENDING order that doesn't have one yet, or returns the existing one",
  security: [{ [bearerAuth.name]: [] }],
  request: { body: { content: { "application/json": { schema: z.object({ orderId: z.string().uuid() }) } } } },
  responses: { 200: { description: "Client secret" }, ...errorResponses },
});

registry.registerPath({
  method: "get",
  path: "/payments/{orderId}/status",
  summary: "Poll payment status for an order (scoped to the caller — another user's order id 404s)",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ orderId: z.string() }) },
  responses: { 200: { description: "Payment status" }, 404: errorResponses[404] },
});

// ---------- Audit logs ----------
registry.registerPath({
  method: "get",
  path: "/admin/audit-logs",
  summary: "[Admin] List audit log entries, filterable by tableName/recordId/performedBy/action",
  security: [{ [bearerAuth.name]: [] }],
  request: { query: z.object({ page: z.coerce.number().optional(), pageSize: z.coerce.number().optional(), tableName: z.string().optional(), recordId: z.string().optional(), performedBy: z.string().uuid().optional(), action: z.enum(["CREATE", "UPDATE", "DELETE"]).optional() }) },
  responses: { 200: { description: "Audit log list" }, 403: errorResponses[403] },
});

registry.registerPath({
  method: "get",
  path: "/admin/audit-logs/record/{tableName}/{recordId}",
  summary: "[Admin] Full chronological history for one specific record",
  security: [{ [bearerAuth.name]: [] }],
  request: { params: z.object({ tableName: z.string(), recordId: z.string() }) },
  responses: { 200: { description: "Ordered audit log entries" }, 403: errorResponses[403] },
});

export function generateOpenApiDocument() {
  const generator = new OpenApiGeneratorV3(registry.definitions);
  return generator.generateDocument({
    openapi: "3.0.0",
    info: {
      title: "HairCo API",
      version: "1.0.0",
      description:
        "E-commerce API for a hair accessories brand. This spec covers the core, most-integrated endpoints — see the Postman collection (postman/HairCo-API.postman_collection.json) for full coverage of every admin/auxiliary route.",
    },
    servers: [{ url: "/api" }],
  });
}
