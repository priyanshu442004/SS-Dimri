"use server";

import { prisma } from "@/lib/db";
import { BusinessRuleError, safeAction, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { audit } from "@/lib/services/audit";
import { birthdaysToday } from "@/lib/services/birthdays";
import { notifyEmployees } from "@/lib/services/notifications";

/** An administrator wishes a colleague a happy birthday from the pop-up: they get it as a notification. */
export async function sendBirthdayWishAction(employeeId: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    const person = (await birthdaysToday(ctx)).find((p) => p.id === employeeId);
    if (!person) throw new BusinessRuleError("It is not their birthday today.");
    const from = ctx.employee ? `${ctx.employee.firstName} ${ctx.employee.lastName ?? ""}`.trim() : ctx.user.name;
    const title = `Happy birthday, ${person.name.split(" ")[0]}! 🎂`;
    const body = `Warm wishes from ${from} and everyone at ${ctx.organization.tradeName}. Have a wonderful year ahead!`;
    // One wish per administrator per person per day, even if the button is pressed again.
    const membership = await prisma.organizationMembership.findFirst({ where: { organizationId: ctx.organization.id, employeeId, status: "ACTIVE" }, select: { userId: true } });
    const since = new Date(Date.now() - 20 * 3600_000);
    if (membership && (await prisma.notification.findFirst({ where: { userId: membership.userId, type: "birthday.wish", body, createdAt: { gte: since } }, select: { id: true } }))) {
      return { ok: true, message: "Already wished today." };
    }
    await prisma.$transaction(async (tx) => {
      await notifyEmployees(tx, ctx.organization.id, [employeeId], { type: "birthday.wish", title, body, link: "/app/notifications" });
      await audit(tx, ctx, "birthday.wished", "employee", employeeId);
    });
    return { ok: true, message: membership ? `Wishes sent to ${person.name}.` : `${person.name} has no login yet, so the wish could not be delivered.` };
  });
}
