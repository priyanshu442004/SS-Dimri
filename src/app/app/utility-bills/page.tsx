import { redirect } from "next/navigation";
import { oldBillsHref } from "@/lib/domain/utility-bills";

// The utility bills moved into Trackers (client, 21 Dec 2026). Saved links and old notifications still work.
export default async function Moved({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(oldBillsHref(await searchParams));
}
