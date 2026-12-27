import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { Panel } from "@/components/ui/panel";
import { StatusChip } from "@/components/ui/status-chip";
import { ProfileForm } from "./profile-form";
import { DocumentRenewals } from "./document-renewals";
import { PhoneVerification } from "./phone-verification";
import { DriverLogoutButton } from "@/components/driver/logout-button";
import { DriverDataUnavailable } from "@/components/driver/data-unavailable";
import { FreshDriverAuthority } from "@/components/driver/fresh-authority";
import { readDriverApi } from "@/lib/driver/api-read";
import {
  ACCOUNT_CLOSED_NOTE,
  ACCOUNT_LABELS as accountLabel,
  accountClosed,
  documentsLink,
  paintingLines,
  papersFirst,
  workBlockLine,
} from "@/lib/driver/profile-views";

export const metadata: Metadata = { title: "Profile" };

const linkClass = "text-green inline-flex min-h-11 items-center text-sm font-medium";

/** Under the page, whatever could be read. */
const account = (
  <div className="flex flex-col items-start">
    <Link href="/driver/change-password" className={linkClass}>
      Change password
    </Link>
    <DriverLogoutButton />
  </div>
);

export default async function DriverProfilePage() {
  const api = createApiClient(await getSessionToken());
  const [profile, vehicles] = await Promise.all([
    readDriverApi(() => api.GET("/api/v1/driver/profile"), { notFoundIsMissing: true }),
    readDriverApi(() => api.GET("/api/v1/driver/vehicles", { params: { query: { limit: 20 } } })),
  ]);
  if (profile.state === "auth" || vehicles.state === "auth") redirect("/login");
  if (profile.state === "unavailable" || vehicles.state !== "ready") {
    return (
      <div className="animate-rise flex flex-col gap-4">
        <h1 className="font-display text-2xl font-semibold tracking-tight">Profile</h1>
        <DriverDataUnavailable
          title="Your profile couldn't be loaded"
          detail="Try again shortly."
          retryHref="/driver/profile"
        />
        {account}
      </div>
    );
  }

  const p = profile.state === "ready" ? profile.data : undefined;
  const active = p?.onboarding_status === "active";
  const closed = p ? accountClosed(p.onboarding_status) : false;
  // D221: an Active driver whose documents or car lapsed stays Active; this line says why.
  const blockLine = p && active ? workBlockLine(p.work_blocks) : null;
  const sendLink = p ? documentsLink(p.work_blocks) : null;
  const documentsFirst = p ? !closed && papersFirst(p.work_blocks) : false;
  const documents = p ? (
    <DocumentRenewals
      driverId={p.user_id}
      fleetName={p.fleet_name}
      vehicles={vehicles.data.items}
      carCount={vehicles.data.total}
      closed={closed}
    />
  ) : null;

  return (
    <div className="animate-rise flex flex-col gap-4">
      <h1 className="font-display text-2xl font-semibold tracking-tight">Profile</h1>
      <FreshDriverAuthority
        refreshKey={crypto.randomUUID()}
        title="You're offline"
        detail="Reconnect to see your profile."
        retryHref="/driver/profile"
      >
        {!p ? (
          <Panel className="p-6 text-center">
            <p className="text-sm font-medium">No driver profile yet</p>
            <p className="text-muted mt-1 text-sm">Your application is still being reviewed.</p>
          </Panel>
        ) : (
          <>
            <Panel className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium">{p.full_name}</p>
                  <p className="text-muted mt-0.5 text-sm break-words">{p.email}</p>
                </div>
                {active ? null : (
                  <StatusChip tone={closed ? "coral" : "amber"}>
                    {accountLabel[p.onboarding_status] ?? "Unknown"}
                  </StatusChip>
                )}
              </div>
              {closed ? (
                <>
                  <p className="text-coral mt-3 text-sm">{ACCOUNT_CLOSED_NOTE}</p>
                  <Link href="/driver/help" className={linkClass}>
                    Contact Terrax Media
                  </Link>
                </>
              ) : null}
              {blockLine ? (
                <>
                  <p className="text-coral mt-3 text-sm">{blockLine}</p>
                  {sendLink ? (
                    <a href="#documents" className={linkClass}>
                      {sendLink}
                    </a>
                  ) : null}
                </>
              ) : null}
              <div className="border-edge/60 text-muted mt-3 border-t pt-3 text-sm">
                {paintingLines(p.painting).map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
            </Panel>
            {documentsFirst ? documents : null}
            <Panel className="scroll-mt-20 p-5" id="details">
              <h2 className="font-display mb-4 text-lg font-semibold">Your details</h2>
              <ProfileForm
                defaults={{
                  license_number: p.license_number ?? "",
                  usual_areas: p.usual_areas,
                  country_code: p.country_code ?? "",
                }}
              />
            </Panel>
            <PhoneVerification savedPhone={p.phone ?? ""} />
            {documentsFirst ? null : documents}
          </>
        )}
      </FreshDriverAuthority>
      {account}
    </div>
  );
}
