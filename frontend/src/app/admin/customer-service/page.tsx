import type { Metadata } from "next";
import { workspaceAccess } from "@/components/staff/workspace-access";
import { ViewTabs } from "@/components/ui/tabs";
import { readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { Complaints } from "./complaints";
import { Contact } from "./contact";
import { Disputes } from "./disputes";
import { Enquiries } from "./enquiries";
import { INBOX_TABS, inboxHref, type InboxQuery } from "./query";

export const metadata: Metadata = { title: "Inbox" };

/** Customer Service's work: conversations, trip disputes, drivers to call and website enquiries. */
export default async function InboxPage({ searchParams }: { searchParams: Promise<InboxQuery> }) {
  const { access, refusal } = await workspaceAccess("customer_service");
  if (refusal) return refusal;
  const query = await searchParams;
  const tab = INBOX_TABS.find((item) => item.id === query.tab)?.id ?? "complaints";
  const counts = await readSourceCounts();
  return (
    <>
      <header className="staff-head">
        <h1>Inbox</h1>
      </header>
      <ViewTabs
        fit
        label="Inbox"
        items={INBOX_TABS.map((item) => ({
          href: inboxHref({ tab: item.id }),
          label: item.label,
          active: item.id === tab,
          count: sourceCount(counts, item.source),
        }))}
      />
      {tab === "complaints" ? (
        <Complaints query={query} can={{ handle: access.can("complaints.handle") }} />
      ) : tab === "disputes" ? (
        <Disputes query={query} />
      ) : tab === "contact" ? (
        <Contact query={query} canRecord={access.can("driver_contact.manage")} />
      ) : (
        <Enquiries query={query} canManage={access.can("advertisers.manage")} />
      )}
    </>
  );
}
