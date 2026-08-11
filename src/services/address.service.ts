import { prisma } from "../lib/prisma";
import { AppError } from "../lib/errors";
import type { AddressType } from "@prisma/client";

const MAX_ADDRESSES_PER_USER = 10;

export async function createAddress(
  userId: string,
  input: {
    type: AddressType;
    label?: string;
    fullName: string;
    street: string;
    addressLine2?: string;
    city: string;
    state: string;
    postalCode: string;
    country: string;
    phone: string;
    isDefault: boolean;
  }
) {
  return prisma.$transaction(async (tx) => {
    const count = await tx.address.count({ where: { userId } });
    if (count >= MAX_ADDRESSES_PER_USER) {
      throw AppError.badRequest(`You can have at most ${MAX_ADDRESSES_PER_USER} addresses`);
    }

    // If this is the first address of its type, force it to be default
    // regardless of what was passed, so users always have exactly one default.
    const existingOfType = await tx.address.count({ where: { userId, type: input.type } });
    const isDefault = input.isDefault || existingOfType === 0;

    if (isDefault) {
      await tx.address.updateMany({
        where: { userId, type: input.type, isDefault: true },
        data: { isDefault: false },
      });
    }

    return tx.address.create({ data: { userId, ...input, isDefault } });
  });
}

export async function updateAddress(
  userId: string,
  addressId: string,
  input: Partial<{
    type: AddressType;
    label: string;
    fullName: string;
    street: string;
    addressLine2: string;
    city: string;
    state: string;
    postalCode: string;
    country: string;
    phone: string;
    isDefault: boolean;
  }>
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.address.findFirst({ where: { id: addressId, userId } });
    if (!existing) throw AppError.notFound("Address not found");

    const targetType = input.type ?? existing.type;

    if (input.isDefault === true) {
      await tx.address.updateMany({
        where: { userId, type: targetType, isDefault: true, id: { not: addressId } },
        data: { isDefault: false },
      });
    }

    return tx.address.update({ where: { id: addressId }, data: input });
  });
}

export async function deleteAddress(userId: string, addressId: string) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.address.findFirst({ where: { id: addressId, userId } });
    if (!existing) throw AppError.notFound("Address not found");

    await tx.address.delete({ where: { id: addressId } });

    // If the deleted address was the default, promote the most recently
    // created remaining address of the same type so users aren't left
    // without a default (checkout can rely on one always existing).
    if (existing.isDefault) {
      const replacement = await tx.address.findFirst({
        where: { userId, type: existing.type },
        orderBy: { createdAt: "desc" },
      });
      if (replacement) {
        await tx.address.update({ where: { id: replacement.id }, data: { isDefault: true } });
      }
    }
  });
}
