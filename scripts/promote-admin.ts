/**
 * Promotes an existing user to ADMIN by email. Run with:
 *   npx tsx scripts/promote-admin.ts someone@example.com
 *
 * Deliberately not an HTTP endpoint — letting any authenticated request set
 * its own role would let anyone self-promote to admin. This requires direct
 * database/script access instead, which is the appropriate trust boundary
 * for granting admin rights.
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const email = process.argv[2];
  if (!email) {
    console.error("Usage: npx tsx scripts/promote-admin.ts <email>");
    process.exit(1);
  }

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    console.error(`No user found with email ${email}. Register the account first via POST /api/auth/register.`);
    process.exit(1);
  }

  const updated = await prisma.user.update({
    where: { email },
    data: { role: "ADMIN" },
  });

  console.log(`Promoted ${updated.email} to ADMIN.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
