import { PrismaClient } from "@prisma/client";
import bcrypt from "bcrypt";

const prisma = new PrismaClient();

async function main() {
  const adminPasswordHash = await bcrypt.hash("Admin123!", 12);
  const admin = await prisma.user.upsert({
    where: { email: "admin@hairco.test" },
    update: {},
    create: {
      email: "admin@hairco.test",
      passwordHash: adminPasswordHash,
      phone: "+15555550100",
      role: "ADMIN",
      emailVerified: true,
    },
  });

  const category = await prisma.category.upsert({
    where: { slug: "hair-clips" },
    update: {},
    create: { name: "Hair Clips", slug: "hair-clips", isActive: true, sortOrder: 1 },
  });

  const product = await prisma.product.upsert({
    where: { slug: "pearl-claw-clip" },
    update: {},
    create: {
      name: "Pearl Claw Clip",
      slug: "pearl-claw-clip",
      description: "A handcrafted pearl-embellished claw clip for thick or thin hair.",
      basePrice: 18.0,
      categoryId: category.id,
      status: "ACTIVE",
      tags: ["pearl", "claw-clip", "bestseller"],
      images: ["https://cdn.example.com/pearl-claw-1.jpg"],
      variants: {
        create: [
          {
            sku: "PCC-IVR-LG",
            variantName: "Ivory / Large",
            attributes: { color: "ivory", size: "large" },
            priceAdjustment: 0,
            stockQuantity: 120,
          },
          {
            sku: "PCC-BLK-LG",
            variantName: "Black / Large",
            attributes: { color: "black", size: "large" },
            priceAdjustment: 0,
            stockQuantity: 85,
          },
          {
            sku: "PCC-IVR-SM",
            variantName: "Ivory / Small",
            attributes: { color: "ivory", size: "small" },
            priceAdjustment: -2.0,
            stockQuantity: 200,
          },
        ],
      },
    },
  });

  console.log({ admin: admin.email, product: product.slug });
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
