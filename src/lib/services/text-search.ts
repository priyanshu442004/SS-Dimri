import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { filterItems } from "@/lib/domain/search-match";

// Server side of the search boxes: the same matching as the suggestions (search-match.ts), so what is
// suggested is also what is found. Names are matched here (full names, word order, similar spelling) and
// become a list of ids; a page adds its own exact fields (PAN, mobile, remark …) beside them.

type ClientName = { tradeName: string; legalName: string | null; clientCode: string | null };
type PersonName = { firstName: string; lastName: string | null; permanentEmployeeCode: string | null; temporaryEmployeeCode: string | null };

export const clientSearchText = (c: ClientName) => [c.tradeName, c.legalName, c.clientCode].filter(Boolean).join(" ");
export const personSearchText = (e: PersonName) => [e.firstName, e.lastName, e.permanentEmployeeCode, e.temporaryEmployeeCode].filter(Boolean).join(" ");

/** Clients whose name, legal name or code matches what was typed. */
export async function clientNameWhere(organizationId: string, q: string): Promise<Prisma.ClientWhereInput> {
  const rows = await prisma.client.findMany({ where: { organizationId }, select: { id: true, tradeName: true, legalName: true, clientCode: true } });
  return { id: { in: filterItems(rows, q, clientSearchText).map((c) => c.id) } };
}

/** Staff whose full name or employee code matches what was typed. */
export async function personNameWhere(organizationId: string, q: string): Promise<Prisma.EmployeeWhereInput> {
  const rows = await prisma.employee.findMany({ where: { organizationId }, select: { id: true, firstName: true, lastName: true, permanentEmployeeCode: true, temporaryEmployeeCode: true } });
  return { id: { in: filterItems(rows, q, personSearchText).map((e) => e.id) } };
}
