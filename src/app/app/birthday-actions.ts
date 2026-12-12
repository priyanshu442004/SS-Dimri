"use server";

import { prisma } from "@/lib/db";
import { AuthorizationError, actionContext } from "@/lib/session";
import { BusinessRuleError, safeAction, type ActionState } from "@/lib/actions";
import { audit } from "@/lib/services/audit";
import { birthdaysToday, wishedToday } from "@/lib/services/birthdays";
import { notifyEmployees } from "@/lib/services/notifications";

/**
 * Any colleague wishes a happy birthday (dashboard card, and the administrators' pop-up): the person gets it
 * as a notification. Their own birthday is not in the list, so nobody can wish themselves.
 */
export async function sendBirthdayWishAction(employeeId: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("app.use");
    if (ctx.role === "CLIENT") throw new AuthorizationError();
    const person = (await birthdaysToday(ctx)).find((p) => p.id === employeeId);
    if (!person) throw new BusinessRuleError("It is not their birthday today.");
    // One wish per colleague per person per day, even if the button is pressed again.
    if ((await wishedToday(ctx, [employeeId])).size) return { ok: true, message: "Already wished today." };
    const from = ctx.employee ? `${ctx.employee.firstName} ${ctx.employee.lastName ?? ""}`.trim() : ctx.user.name;
    const title = `Happy birthday, ${person.name.split(" ")[0]}! 🎂`;
    const body = `Warm wishes from ${from}. Have a wonderful year ahead!`;
    const hasLogin = (await prisma.organizationMembership.count({ where: { organizationId: ctx.organization.id, employeeId, status: "ACTIVE" } })) > 0;
    await prisma.$transaction(async (tx) => {
      await notifyEmployees(tx, ctx.organization.id, [employeeId], { type: "birthday.wish", title, body, link: "/app/notifications" });
      await audit(tx, ctx, "birthday.wished", "employee", employeeId);
    });
    return { ok: true, message: hasLogin ? `Wishes sent to ${person.name}.` : `${person.name} has no login yet, so the wish could not be delivered.` };
  });
}
