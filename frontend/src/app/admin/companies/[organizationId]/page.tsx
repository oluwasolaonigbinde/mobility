import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import {
  ActionDialog,
  DialogField,
  type ActionDialogProps,
} from "@/components/staff/action-dialog";
import { ListFoot } from "@/components/staff/list-foot";
import { ActivityList } from "@/components/staff/activity-list";
import { Chip } from "@/components/staff/chips";
import { MailLink, PhoneLink } from "@/components/staff/contact-links";
import { DataTable } from "@/components/staff/data-table";
import { RecordHeader } from "@/components/staff/record-header";
import { RecordUnavailable } from "@/components/staff/record-unavailable";
import { Facts } from "@/components/staff/review-layout";
import { Empty, Unavailable } from "@/components/staff/states";
import { CountryOptions } from "@/components/ui/country-options";
import { ViewTabs } from "@/components/ui/tabs";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient, type ApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { STAFF_TOPIC } from "@/lib/complaints/labels";
import { COUNTRIES } from "@/lib/countries";
import { formatMoney } from "@/lib/format";
import { requireStaff } from "@/lib/staff/access";
import { readActivity } from "@/lib/staff/activity";
import { CAMPAIGN_STATUS } from "@/lib/staff/campaign-status";
import { companyStatus, inviteEnds } from "@/lib/staff/companies";
import { dayRange, shortDay } from "@/lib/staff/format";
import { NONE, NOT_GIVEN } from "@/lib/staff/none";
import { offsetOf } from "@/lib/staff/query";
import { companyActions, type CompanyAction } from "@/lib/staff/record-actions";
import { readAdvertiserCompany } from "../../entity-reads";
import { RowStatus } from "../../customer-service/status";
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
/** What a tab other than Overview also offers: the rest stand beside the facts they change. */
const EVERY_TAB: CompanyAction[] = ["send_invite", "restore"];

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
      <RecordUnavailable
        back={backFallback("company", access.departments)}
        title="Company"
        what="this company"
        retryHref={root}
      />
    );

  const tabs = beforeFirstSignIn(record) ? TABS.slice(0, 1) : TABS;
  const tab: Tab = tabs.find((item) => item.id === query.tab)?.id ?? "overview";
  const { primary, more } = companyActions(access.can, {
    status: record.status,
    login: record.login.status,
  });
  const actions = [...(primary ? [primary] : []), ...more].filter(
    (action) => tab === "overview" || EVERY_TAB.includes(action),
  );
  const login =
    actions.includes("suspend_login") || actions.includes("restore_login")
      ? await readLogin(api, organizationId)
      : undefined;
  const dialogs = actionDialogs(record, profile, login, access.can("advertisers.billing_details"));
  const buttons = actions.flatMap((action) => {
    const dialog = dialogs[action];
    return dialog ? [<ActionDialog key={action} {...dialog} />] : [];
  });
  // The same status word as the Companies list: the company's state, then its login's.
  const status = companyStatus(record.login);
  const ends = inviteEnds(record.login);
  const tabHref = (id: Tab) => (id === "overview" ? root : `${root}?tab=${id}`);

  return (
    <>
      <RecordHeader
        back={backFallback("company", access.departments)}
        title={record.name}
        status={
          // Active is the normal state: nothing to say beside the name.
          status.tone === "quiet" ? undefined : <Chip tone={status.tone}>{status.label}</Chip>
        }
        sub={ends}
        primary={buttons.length ? buttons : undefined}
        tabs={
          tabs.length > 1 ? (
            <ViewTabs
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

function field(item: CompanyField, profile: Profile) {
  const value = String(profile[item.name as keyof Profile] ?? "");
  if (item.kind === "textarea")
    return (
      <div key={item.name} className="staff-field-wide">
        <DialogField label={item.label}>
          <textarea name={item.name} maxLength={item.max} rows={3} defaultValue={value} />
        </DialogField>
      </div>
    );
  return (
    <DialogField key={item.name} label={item.label}>
      {item.kind === "country" ? (
        <select name={item.name} defaultValue={value.toUpperCase()}>
          <option value="">Choose a country</option>
          <CountryOptions saved={value.toUpperCase()} />
        </select>
      ) : (
        <input
          name={item.name}
          type={item.kind}
          maxLength={item.max}
          required={item.name === "name"}
          defaultValue={value}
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
          long: true,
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
      description:
        // Exactly what suspension does: the company's pages refuse its people and its
        // notifications stop. Their logins are untouched, so signing in still works.
        "Its people can't use their Cardvert pages and its notifications stop, until you restore it. Their logins still work.",
      confirmLabel: "Suspend",
      tone: "danger",
      variant: "danger",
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
            description: `${record.login.email ?? "This person"} can't sign in until you restore the login. The company stays as it is.`,
            confirmLabel: "Suspend",
            tone: "danger" as const,
            variant: "danger" as const,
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

/** A contact's name, email and phone, each on its own line to read, press or copy. */
function Contact({
  name,
  email,
  phone,
}: Record<"name" | "email" | "phone", string | null | undefined>) {
  if (!name && !email && !phone) return NOT_GIVEN;
  return (
    <span className="grid justify-items-start gap-1">
      {name ? <span>{name}</span> : null}
      {email ? <MailLink address={email} /> : null}
      {phone ? <PhoneLink number={phone} /> : null}
    </span>
  );
}

/** "14 Aminu Kano Crescent, Wuse II, Abuja, FCT, Nigeria". */
function addressOf(profile: Profile): string {
  const country = profile.address_country_code?.toUpperCase();
  return [
    profile.address_line_1,
    profile.address_line_2,
    profile.address_city,
    profile.address_region,
    profile.address_postal_code,
    country && (COUNTRIES[country] ?? country),
  ]
    .filter(Boolean)
    .join(", ");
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
    {
      label: "Login",
      value: record.login.email ? <MailLink address={record.login.email} /> : undefined,
    },
    {
      label: "How they joined",
      value: record.joined === "registered_online" ? "Registered online" : "Added by staff",
    },
  ];
  return (
    <section className="staff-surface" aria-label="Overview">
      {profile ? (
        <Facts
          items={[
            ...items,
            {
              label: "Billing contact",
              value: (
                <Contact
                  name={profile.billing_contact_name}
                  email={profile.billing_email}
                  phone={profile.billing_contact_phone}
                />
              ),
              private: true,
            },
            {
              label: "Campaign contact",
              value: (
                <Contact
                  name={profile.operational_contact_name}
                  email={profile.operational_contact_email}
                  phone={profile.operational_contact_phone}
                />
              ),
              private: true,
            },
            { label: "Address", value: addressOf(profile), private: true },
            ...(profile.industry ? [{ label: "Industry", value: profile.industry }] : []),
            ...(profile.profile_notes
              ? [
                  {
                    label: "Notes",
                    value: <span className="whitespace-pre-line">{profile.profile_notes}</span>,
                  },
                ]
              : []),
          ]}
        />
      ) : (
        <>
          <Facts items={items} />
          <Unavailable what="the company's details" retryHref={retry} />
        </>
      )}
    </section>
  );
}

/** "Sun 3 Jan – Wed 10 Feb", or the one day that is set. */
function campaignDays(start: string | null, end: string | null): string {
  const both = dayRange(start, end);
  if (both) return both;
  const [from, to] = [shortDay(start), shortDay(end)];
  return from ? `From ${from}` : to ? `Until ${to}` : "No dates yet";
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
          <Unavailable what="campaigns" retryHref={offset ? `${root}&offset=${offset}` : root} />
        ) : (
          <DataTable<Campaign>
            caption="Campaigns"
            rows={page.items}
            rowKey={(row) => row.id}
            stack="rows"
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
                phone: "amount",
                cell: (row) => {
                  const look = CAMPAIGN_STATUS[row.status] ?? { label: "Unknown" };
                  return <Chip tone={look.tone}>{look.label}</Chip>;
                },
              },
              {
                key: "dates",
                header: "Dates",
                cell: (row) => (
                  <span className="staff-num">{campaignDays(row.start_at, row.end_at)}</span>
                ),
              },
            ]}
          />
        )}
        {page ? (
          <ListFoot
            total={page.total}
            limit={PAGE}
            offset={offset}
            hrefFor={(value) => (value ? `${root}&offset=${value}` : root)}
          />
        ) : null}
      </section>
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
  const owing = record.owing.length ? record.owing : [{ amount: "0", currency: "NGN" }];
  return (
    <>
      <p className="staff-owing">
        <span>Owing</span>
        <span className="grid">
          {owing.map((item) => (
            <strong key={item.currency} className="staff-num">
              {formatMoney(item.amount, item.currency)}
            </strong>
          ))}
        </span>
      </p>
      <section className="staff-surface" aria-label="Invoices">
        {!page ? (
          <Unavailable what="invoices" retryHref={offset ? `${root}&offset=${offset}` : root} />
        ) : (
          <InvoiceTable rows={page.items} empty="No invoices." company={false} />
        )}
        {page ? (
          <ListFoot
            total={page.total}
            limit={PAGE}
            offset={offset}
            hrefFor={(value) => (value ? `${root}&offset=${value}` : root)}
          />
        ) : null}
      </section>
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
  // A column of dashes says nothing: About stands only when a message on the page has it.
  const about = page?.items.some((row) => row.reference_label);
  return (
    <>
      <section className="staff-surface" aria-label="Messages">
        {!page ? (
          <Unavailable what="messages" retryHref={offset ? `${root}&offset=${offset}` : root} />
        ) : (
          <DataTable<Conversation>
            caption="Messages"
            rows={page.items}
            rowKey={(row) => row.id}
            stack="rows"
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
              ...(about
                ? [
                    {
                      key: "about",
                      header: "About",
                      cell: (row: Conversation) => row.reference_label ?? NONE,
                    },
                  ]
                : []),
              {
                key: "last",
                header: "Last message",
                phone: "amount",
                cell: (row) => (
                  <span className="staff-num max-sm:text-muted max-sm:text-sm max-sm:font-normal">
                    {shortDay(row.last_message_at)}
                  </span>
                ),
              },
              {
                key: "status",
                header: "Status",
                cell: (row) => <RowStatus item={{ kind: "complaint", row }} mixed />,
              },
            ]}
          />
        )}
        {page ? (
          <ListFoot
            total={page.total}
            limit={PAGE}
            offset={offset}
            hrefFor={(value) => (value ? `${root}&offset=${value}` : root)}
          />
        ) : null}
      </section>
    </>
  );
}
