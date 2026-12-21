import { redirect } from "next/navigation";
import { oldBillsHref } from "@/lib/domain/utility-bills";

// The page above a single bill is the Utility bills tab of Trackers.
export default async function Moved({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(oldBillsHref(await searchParams));
}
