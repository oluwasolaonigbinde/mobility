import type { Metadata } from "next";
import { workspaceAccess } from "@/components/staff/workspace-access";
import { OpenConversation } from "./conversation";
import { OpenEnquiry } from "./enquiries";
import { inboxView, uuid, type InboxQuery } from "./query";
import { InboxTable } from "./table";

/** An opened item has its own name, so Back from its driver or company says what it returns to. */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<InboxQuery>;
}): Promise<Metadata> {
  const query = await searchParams;
  return { title: uuid(query.open) ? "Message" : uuid(query.enquiry) ? "Enquiry" : "Inbox" };
}

/**
 * Customer Service's work in one table: conversations, trip disputes, drivers to call and
 * website enquiries. `open` shows one conversation alone, and `enquiry` one enquiry, whatever
 * else the address says.
 */
export default async function InboxPage({ searchParams }: { searchParams: Promise<InboxQuery> }) {
  const { access, refusal } = await workspaceAccess("customer_service");
  if (refusal) return refusal;
  const query = await searchParams;
  const view = inboxView(query);
  const open = uuid(query.open);
  const enquiry = uuid(query.enquiry);
  if (open)
    return (
      <OpenConversation id={open} view={view} can={{ handle: access.can("complaints.handle") }} />
    );
  if (enquiry)
    return (
      <OpenEnquiry id={enquiry} view={view} can={{ manage: access.can("advertisers.manage") }} />
    );
  return (
    <>
      <header className="staff-head">
        <h1>Inbox</h1>
      </header>
      <InboxTable view={view} can={{ record: access.can("driver_contact.manage") }} />
    </>
  );
}
