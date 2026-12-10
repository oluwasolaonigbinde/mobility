import type { Metadata } from "next";
import { workspaceAccess } from "@/components/staff/workspace-access";
import { OpenConversation } from "./conversation";
import { OpenEnquiry } from "./enquiries";
import { inboxView, uuid, type InboxQuery } from "./query";
import { InboxTable } from "./table";

export const metadata: Metadata = { title: "Inbox" };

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
  return (
    <>
      <header className="staff-head">
        <h1>Inbox</h1>
      </header>
      {open ? (
        <OpenConversation id={open} view={view} can={{ handle: access.can("complaints.handle") }} />
      ) : enquiry ? (
        <OpenEnquiry id={enquiry} view={view} can={{ manage: access.can("advertisers.manage") }} />
      ) : (
        <InboxTable
          view={view}
          can={{
            handle: access.can("complaints.handle"),
            record: access.can("driver_contact.manage"),
            manage: access.can("advertisers.manage"),
          }}
        />
      )}
    </>
  );
}
