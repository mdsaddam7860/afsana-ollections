import { Router } from "express";
import { prisma } from "../lib/prisma";
import { AppError } from "../lib/errors";
import { requireAuth } from "../middleware/auth";
import { updateProfileSchema, createAddressSchema, updateAddressSchema } from "../schemas/user.schema";
import { createAddress, updateAddress, deleteAddress } from "../services/address.service";

export const userRouter = Router();

userRouter.get("/users/me", requireAuth, async (req, res) => {
  const user = await prisma.user.findFirst({
    where: { id: req.user!.id, deletedAt: null },
    select: { id: true, email: true, name: true, phone: true, role: true, emailVerified: true, createdAt: true },
  });
  if (!user) throw AppError.notFound("User not found");
  res.json({ success: true, data: user });
});

userRouter.patch("/users/me", requireAuth, async (req, res) => {
  const body = updateProfileSchema.parse(req.body);

  if (body.email) {
    const existing = await prisma.user.findFirst({ where: { email: body.email, id: { not: req.user!.id } } });
    if (existing) throw AppError.conflict("Email already in use");
  }

  const updated = await prisma.user.update({
    where: { id: req.user!.id },
    data: body,
    select: { id: true, email: true, name: true, phone: true, role: true, emailVerified: true },
  });
  res.json({ success: true, data: updated });
});

userRouter.get("/users/me/addresses", requireAuth, async (req, res) => {
  const addresses = await prisma.address.findMany({
    where: { userId: req.user!.id },
    orderBy: [{ type: "asc" }, { isDefault: "desc" }, { createdAt: "desc" }],
  });
  res.json({ success: true, data: addresses });
});

userRouter.post("/users/me/addresses", requireAuth, async (req, res) => {
  const body = createAddressSchema.parse(req.body);
  const address = await createAddress(req.user!.id, body);
  res.status(201).json({ success: true, data: address });
});

userRouter.patch("/users/me/addresses/:id", requireAuth, async (req, res) => {
  const body = updateAddressSchema.parse(req.body);
  const address = await updateAddress(req.user!.id, req.params.id!, body);
  res.json({ success: true, data: address });
});

userRouter.delete("/users/me/addresses/:id", requireAuth, async (req, res) => {
  await deleteAddress(req.user!.id, req.params.id!);
  res.json({ success: true, data: { message: "Address deleted" } });
});
