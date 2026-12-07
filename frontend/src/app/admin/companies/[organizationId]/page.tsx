import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import {
  ActionDialog,
  DialogField,
  MoreMenu,
  type ActionDialogProps,
  type MoreItem,
} from "@/components/staff/action-dialog";
import { ActivityList } from "@/components/staff/activity-list";
import { Chip } from "@/components/staff/chips";
import { DataTable } from "@/components/staff/data-table";
import { FiguresBand } from "@/components/staff/figures-band";
import { RecordHeader } from "@/components/staff/record-header";
import { Facts } from "@/components/staff/review-layout";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { ViewTabs } from "@/components/ui/tabs";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient, type ApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { STAFF_STATUS, STAFF_TOPIC } from "@/lib/complaints/labels";
import { formatMoney } from "@/lib/format";
import { requireStaff } from "@/lib/staff/access";
import { readActivity } from "@/lib/staff/activity";
import { CAMPAIGN_STATUS } from "@/lib/staff/campaign-status";
import { shortDay, waitingFor } from "@/lib/staff/format";
import { offsetOf } from "@/lib/staff/query";
import { companyActions, type CompanyAction } from "@/lib/staff/record-actions";
import { readAdvertiserCompany } from "../../entity-reads";
import { InvoiceTable } from "../../finance/payments/invoices";
import { companyStatusAction, editCompanyAction, loginStatusAction } from "../actions";
import { COMPANY_FIELDS, type CompanyField } from "../fields";
import { inviteDialog } from "../invite";
import { backFallback } from "@/lib/staff/back-trail";

type Profile = components["schemas"]["CompanyProfileRead"];
type Campaign = components["schemas"]["AdminCampaignListItemRead"];
type Conversation = components["schemas"]["StaffComplaintSummaryRead"];

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "campaigns", label: "Campaigns" },
  { id: "money", label: "Money" },
  { id: "messages", label: "Messages" },
  { id: "activity", label: "Activity" },
] as const;
type Tab = (typeof TABS)[number]["id"];
const PAGE = 25;
/** Shown as buttons, the main one last; the rest go under More only when there are three or more. */
const NAMED: CompanyAction[] = ["edit_details", "edit_billing", "send_invite", "restore"];

/** One status in words: the company's, or its login's while the company is active. */
function statusOf(record: CompanyRecord): { label: string; tone?: "green" | "red" } {
  if (record.status === "suspended") return { label: "Suspended", tone: "red" };
  if (record.status !== "active") return { label: "Disabled" };
  switch (record.login.status) {
    case "active":
      return { label: "Active", tone: "green" };
    case "suspended":
      return { label: "Suspended", tone: "red" };
    case "invited":
      return { label: "Invited, not signed in yet" };
    case "expired":
      return { label: "Invite expired" };
    default:
      return { label: "No login yet" };
  }
}

/**
 * A login that has never worked: nothing but details and the invite to show. A login
 * that once worked never returns to none, invited or expired, and anything the company
 * already has (a campaign, money owed, a conversation) keeps every tab.
 */
function beforeFirstSignIn(record: CompanyRecord): boolean {
  return (
    ["none", "invited", "expired"].includes(record.login.status) &&
    Object.values(record.campaigns).every((count) => count === 0) &&
    !record.owing.length &&
    !record.open_conversations
  );
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ organizationId: string }>;
}): Promise<Metadata> {
  try {
    const { data } = await readAdvertiserCompany((await params).organizationId);
    return { title: data?.name ?? "Company" };
  } catch (error) {
    adminValueFailure(error);
    return { title: "Company" };
  }
}

/** One company: who to contact, its campaigns, money, conversations and history. */
export default async function CompanyPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string }>;
  searchParams: Promise<{ tab?: string; offset?: string }>;
}) {
  const access = await requireStaff();
  const { organizationId } = await params;
  const query = await searchParams;
  const offset = offsetOf(query.offset);
  const api = createApiClient(await getSessionToken());
  const root = `/admin/companies/${organizationId}`;

  const [record, profile] = await Promise.all([
    api
      .GET("/api/v1/admin/advertiser-organizations/{organization_id}", {
        params: { path: { organization_id: organizationId } },
      })
      .then(({ data }) => data)
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 404) notFound();
        return adminValueFailure(error);
      }),
    readAdvertiserCompany(organizationId)
      .then(({ data }) => data)
      .catch(adminValueFailure),
  ]);
  if (!record || record.id !== organizationId)
    return (
      <>
        <RecordHeader back={backFallback("company", access.departments)} title="Company" />
        <Unavailable retryHref={root} />
      </>
    );

  const tabs = beforeFirstSignIn(record) ? TABS.slice(0, 1) : TABS;
  const tab: Tab = tabs.find((item) => item.id === query.tab)?.id ?? "overview";
  const { primary, more } = companyActions(access.can, {
    status: record.status,
    login: record.login.status,
  });
  const login =
    more.includes("suspend_login") || more.includes("restore_login")
      ? await readLogin(api, organizationId)
      : undefined;
  const dialogs = actionDialogs(record, profile, login, access.can("advertisers.billing_details"));
  const actions = [...(primary ? [primary] : []), ...more];
  const named = NAMED.filter((action) => actions.includes(action));
  const others = actions.filter((action) => !named.includes(action));
  const menu = others.length >= 3;
  const buttons = [...(menu ? [] : others), ...named].flatMap((action) => {
    const dialog = dialogs[action];
    return dialog ? [<ActionDialog key={action} {...dialog} />] : [];
  });
  const moreItems: MoreItem[] = menu
    ? others.flatMap((action) => {
        const dialog = dialogs[action];
        return dialog ? [{ kind: "dialog" as const, ...dialog }] : [];
      })
    : [];
  const status = statusOf(record);
  const until = record.login.status === "invited" ? shortDay(record.login.invite_expires_at) : null;
  const tabHref = (id: Tab) => (id === "overview" ? root : `${root}?tab=${id}`);

  return (
    <>
      <RecordHeader
        back={backFallback("company", access.departments)}
        title={record.name}
        status={<Chip tone={status.tone}>{status.label}</Chip>}
        sub={until ? `Invite sent, valid until ${until}` : undefined}
        primary={
          buttons.length || moreItems.length ? (
            <>
              <MoreMenu items={moreItems} />
              {buttons}
            </>
          ) : undefined
        }
        tabs={
          tabs.length > 1 ? (
            <ViewTabs
              fit
              label="Company"
              items={tabs.map((item) => ({
                href: tabHref(item.id),
                label: item.label,
                active: item.id === tab,
              }))}
            />
          ) : undefined
        }
      />
      {tab === "overview" ? (
        <Overview record={record} profile={profile} retry={root} />
      ) : tab === "campaigns" ? (
        <Campaigns api={api} organizationId={organizationId} offset={offset} root={tabHref(tab)} />
      ) : tab === "money" ? (
        <Money api={api} record={record} offset={offset} root={tabHref(tab)} />
      ) : tab === "messages" ? (
        <Messages api={api} organizationId={organizationId} offset={offset} root={tabHref(tab)} />
      ) : (
        <ActivityList
          page={await readActivity(api, "company", organizationId, offset).catch(adminValueFailure)}
          offset={offset}
          retryHref={tabHref(tab)}
          hrefFor={(value) => `${tabHref(tab)}&offset=${value}`}
          campaigns
        />
      )}
    </>
  );
}

type CompanyRecord = components["schemas"]["CompanyRecordRead"];
type Dialog = Omit<ActionDialogProps, "openOnMount" | "onClosed">;

/** The company's login user, for Super Admin's suspend and restore. */
async function readLogin(api: ApiClient, organizationId: string) {
  try {
    const { data } = await api.GET(
      "/api/v1/admin/advertiser-organizations/{organization_id}/members",
      {
        params: { path: { organization_id: organizationId }, query: { limit: 10, offset: 0 } },
      },
    );
    return data?.items.find(
      ({ user }) => user.role === "advertiser" && ["active", "suspended"].includes(user.status),
    )?.user;
  } catch (error) {
    return adminValueFailure(error);
  }
}

function field(item: CompanyField, profile: Profile | undefined) {
  const value = profile?.[item.name as keyof Profile] ?? "";
  return (
    <DialogField key={item.name} label={item.label}>
      {item.kind === "textarea" ? (
        <textarea name={item.name} maxLength={item.max} rows={3} defaultValue={String(value)} />
      ) : (
        <input
          name={item.name}
          type={item.kind}
          maxLength={item.max}
          required={item.name === "name"}
          defaultValue={String(value)}
        />
      )}
    </DialogField>
  );
}

function actionDialogs(
  record: CompanyRecord,
  profile: Profile | undefined,
  login: { id: string; status: string } | undefined,
  canBilling: boolean,
): Partial<Record<CompanyAction, Dialog>> {
  const id = { organization_id: record.id };
  const edit = (billingOnly: boolean): Dialog | undefined =>
    profile
      ? {
          label: billingOnly ? "Edit billing details" : "Edit details",
          title: billingOnly ? "Edit billing details" : "Edit details",
          confirmLabel: "Save",
          variant: "secondary",
          action: editCompanyAction,
          hidden: id,
          children: COMPANY_FIELDS.filter((item) =>
            billingOnly ? item.billing : !item.billing || canBilling,
          ).map((item) => field(item, profile)),
        }
      : undefined;
  return {
    send_invite: {
      ...inviteDialog(
        record.id,
        record.login,
        record.login.email ?? profile?.operational_contact_email ?? profile?.billing_email ?? "",
      ),
      variant: "primary",
    },
    edit_details: edit(false),
    edit_billing: edit(true),
    suspend: {
      label: "Suspend company",
      title: `Suspend ${record.name}?`,
      description: "Its login stops working until the company is restored.",
      confirmLabel: "Suspend",
      tone: "danger",
      variant: "secondary",
      action: companyStatusAction,
      hidden: { ...id, status: "suspended" },
    },
    restore: {
      label: "Restore company",
      title: `Restore ${record.name}?`,
      confirmLabel: "Restore",
      action: companyStatusAction,
      hidden: { ...id, status: "active" },
    },
    ...(login
      ? {
          suspend_login: {
            label: "Suspend login",
            title: "Suspend this login?",
            description: record.login.email ?? undefined,
            confirmLabel: "Suspend",
            tone: "danger" as const,
            variant: "secondary" as const,
            action: loginStatusAction,
            hidden: { ...id, user_id: login.id, status: "suspended" },
          },
          restore_login: {
            label: "Restore login",
            title: "Restore this login?",
            description: record.login.email ?? undefined,
            confirmLabel: "Restore",
            variant: "secondary" as const,
            action: loginStatusAction,
            hidden: { ...id, user_id: login.id, status: "active" },
          },
        }
      : {}),
  };
}

/** "A · B · C"; a no-break space keeps each "·" with the item after it when the line wraps. */
function joined(...parts: (string | null | undefined)[]): string | undefined {
  return parts.filter(Boolean).join(" \u00b7\u00a0") || undefined;
}

function Overview({
  record,
  profile,
  retry,
}: {
  record: CompanyRecord;
  profile: Profile | undefined;
  retry: string;
}) {
  const items: { label: string; value: ReactNode; private?: boolean }[] = [
    // The login's state is the page's status; its email is here.
    { label: "Login", value: record.login.email },
  ];
  return (
    <section className="staff-surface staff-section-pad pb-3" aria-label="Overview">
      {profile ? (
        <Facts
          items={[
            ...items,
            {
              label: "Billing contact",
              value: joined(
                profile.billing_contact_name,
                profile.billing_email,
                profile.billing_contact_phone,
              ),
              private: true,
            },
            {
              label: "Operations contact",
              value: joined(
                profile.operational_contact_name,
                profile.operational_contact_email,
                profile.operational_contact_phone,
              ),
              private: true,
            },
            {
              label: "Address",
              value: joined(
                profile.address_line_1,
                profile.address_line_2,
                profile.address_city,
                profile.address_region,
                profile.address_postal_code,
                profile.address_country_code,
              ),
              private: true,
            },
            { label: "Industry", value: profile.industry },
            {
              label: "Notes",
              value: profile.profile_notes ? (
                <span className="whitespace-pre-line">{profile.profile_notes}</span>
              ) : undefined,
            },
          ]}
        />
      ) : (
        <>
          <Facts items={items} />
          <Unavailable retryHref={retry}>
            Couldn&apos;t load the company&apos;s details.
          </Unavailable>
        </>
      )}
    </section>
  );
}

async function Campaigns({
  api,
  organizationId,
  offset,
  root,
}: {
  api: ApiClient;
  organizationId: string;
  offset: number;
  root: string;
}) {
  const page = await api
    .GET("/api/v1/admin/campaigns", {
      params: { query: { organization_id: organizationId, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  return (
    <>
      <section className="staff-surface" aria-label="Campaigns">
        {!page ? (
          <Unavailable retryHref={offset ? `${root}&offset=${offset}` : root} />
        ) : (
          <DataTable<Campaign>
            caption="Campaigns"
            rows={page.items}
            rowKey={(row) => row.id}
            empty={<Empty>No campaigns.</Empty>}
            columns={[
              {
                key: "campaign",
                header: "Campaign",
                cell: (row) => (
                  <Link href={`/admin/campaigns/${row.id}`} className="staff-row-link font-medium">
                    {row.name}
                  </Link>
                ),
              },
              {
                key: "status",
                header: "Status",
                cell: (row) => {
                  const look = CAMPAIGN_STATUS[row.status] ?? { label: "Unknown" };
                  return <Chip tone={look.tone}>{look.label}</Chip>;
                },
              },
              {
                key: "dates",
                header: "Dates",
                cell: (row) => (
                  <span className="staff-num">
                    {row.start_at || row.end_at
                      ? `${shortDay(row.start_at) ?? "—"} to ${shortDay(row.end_at) ?? "—"}`
                      : "—"}
                  </span>
                ),
              },
            ]}
          />
        )}
      </section>
      {page ? (
        <Pagination
          total={page.total}
          limit={PAGE}
          offset={offset}
          hrefFor={(value) => (value ? `${root}&offset=${value}` : root)}
        />
      ) : null}
    </>
  );
}

async function Money({
  api,
  record,
  offset,
  root,
}: {
  api: ApiClient;
  record: CompanyRecord;
  offset: number;
  root: string;
}) {
  const page = await api
    .GET("/api/v1/admin/invoices", {
      params: { query: { organization_id: record.id, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const owing = record.owing.length
    ? record.owing.map((item) => formatMoney(item.amount, item.currency)).join(" · ")
    : formatMoney("0", "NGN");
  return (
    <>
      <FiguresBand
        label="Money"
        figures={[
          {
            label: "Owing",
            value: <span className="staff-num">{owing}</span>,
            note: "Issued invoices not yet paid.",
          },
        ]}
      />
      <section className="staff-surface mt-6" aria-label="Invoices">
        {!page ? (
          <Unavailable retryHref={offset ? `${root}&offset=${offset}` : root} />
        ) : (
          <InvoiceTable rows={page.items} empty="No invoices." company={false} />
        )}
      </section>
      {page ? (
        <Pagination
          total={page.total}
          limit={PAGE}
          offset={offset}
          hrefFor={(value) => (value ? `${root}&offset=${value}` : root)}
        />
      ) : null}
    </>
  );
}

async function Messages({
  api,
  organizationId,
  offset,
  root,
}: {
  api: ApiClient;
  organizationId: string;
  offset: number;
  root: string;
}) {
  const page = await api
    .GET("/api/v1/admin/complaints", {
      params: { query: { organization_id: organizationId, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const now = new Date();
  return (
    <>
      <section className="staff-surface" aria-label="Messages">
        {!page ? (
          <Unavailable retryHref={offset ? `${root}&offset=${offset}` : root} />
        ) : (
          <DataTable<Conversation>
            caption="Messages"
            rows={page.items}
            rowKey={(row) => row.id}
            empty={<Empty>No messages.</Empty>}
            columns={[
              {
                key: "topic",
                header: "Topic",
                cell: (row) => (
                  <span className="grid min-w-0">
                    <Link
                      href={`/admin/customer-service?open=${row.id}`}
                      className="staff-row-link font-medium"
                    >
                      {STAFF_TOPIC[row.category]}
                    </Link>
                    {row.preview ? (
                      <span className="staff-sub min-w-0 truncate">{row.preview}</span>
                    ) : null}
                  </span>
                ),
              },
              { key: "about", header: "About", cell: (row) => row.reference_label ?? "—" },
              {
                key: "last",
                header: "Last message",
                cell: (row) => (
                  <span className="staff-num">{waitingFor(row.last_message_at, now)}</span>
                ),
              },
              {
                key: "status",
                header: "Status",
                cell: (row) => (row.with_operations ? "With Operations" : STAFF_STATUS[row.status]),
              },
            ]}
          />
        )}
      </section>
      {page ? (
        <Pagination
          total={page.total}
          limit={PAGE}
          offset={offset}
          hrefFor={(value) => (value ? `${root}&offset=${value}` : root)}
        />
      ) : null}
    </>
  );
}
