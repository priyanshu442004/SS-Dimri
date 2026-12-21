import { redirect } from "next/navigation";
import { billHref } from "@/lib/domain/utility-bills";

// A bill now opens inside Trackers (client, 21 Dec 2026); links in older notifications still work.
export default async function Moved({ params }: { params: Promise<{ id: string }> }) {
  redirect(billHref(encodeURIComponent((await params).id)));
}
