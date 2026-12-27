import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/current-user";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { buttonClass } from "@/components/ui/button";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { Panel } from "@/components/ui/panel";
import { FreshDriverAuthority } from "@/components/driver/fresh-authority";
import { JobAreas } from "@/components/driver/job-areas";
import { JobExtension } from "@/components/driver/job-extension";
import { PhonePrompt } from "@/components/driver/phone-prompt";
import { presentHomeEarnings, type HomeEarnings } from "@/lib/driver/daily-earnings";
import { frozenJob } from "@/lib/driver/frozen-job";
import { presentHomeWork } from "@/lib/driver/home";
import { loadDriverCampaignJourney } from "@/lib/driver/load-campaign-journey";
import { loadDailyEarnings } from "@/lib/driver/load-daily-earnings";
import { TripTracker } from "./track/trip-tracker";

export const metadata: Metadata = { title: "Home" };

export default async function DriverHomePage() {
  const me = await requireRole("driver");
  const api = createApiClient(await getSessionToken());
  const [work, earnings] = await Promise.all([loadDriverCampaignJourney(), loadDailyEarnings(api)]);
  if (earnings.state === "auth") redirect("/login");
  const { job, heading, text, alert, start, action, phoneSetup } = presentHomeWork(work);
  return (
    <FreshDriverAuthority
      refreshKey={crypto.randomUUID()}
      title="You're offline"
      detail="Your job and earnings show again once you reconnect."
      retryHref="/driver"
    >
      <div className="animate-rise flex flex-col gap-4">
        <h1 className="font-display pt-3 pb-2 text-2xl font-semibold">
          Hello, {me.user.full_name.split(" ")[0]}
        </h1>
        <Panel className="grid gap-5 p-5">
          <div className="grid gap-2">
            <h2 className="font-display text-xl font-semibold">{heading}</h2>
            {job ? <p className="text-muted">Car {job.plateNumber}</p> : null}
            {text.filter(Boolean).map((line) => (
              <p key={line} className="leading-6">
                {line}
              </p>
            ))}
            {alert ? <p role="alert">{alert}</p> : null}
          </div>
          {start ? (
            <TripTracker
              assignment={work.trackerAssignment}
              initialTrip={null}
              driverId={me.user.id}
              compact
            />
          ) : action ? (
            <Link href={action.href} className={buttonClass("primary", "h-14 w-full text-base")}>
              {action.label}
            </Link>
          ) : null}
          <JobExtension view={work.extension} />
          {job ? (
            <JobAreas
              job={
                work.visualAssignment?.id === job.id ? work.visualAssignment.job : frozenJob(null)
              }
            />
          ) : null}
        </Panel>
        {earnings.state === "ready" ? (
          <Earnings money={presentHomeEarnings(earnings.data, new Date())} />
        ) : (
          <DataUnavailable what="Your earnings" reason="operational" retryHref="/driver" />
        )}
        {phoneSetup ? <PhonePrompt driverId={me.user.id} /> : null}
      </div>
    </FreshDriverAuthority>
  );
}

function Earnings({ money }: { money: HomeEarnings }) {
  return (
    <Panel className="p-5">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="font-display text-xl font-semibold">Earnings</h2>
        <Link href="/driver/earnings" className="text-amber -my-3 py-3 font-medium">
          See all
        </Link>
      </div>
      {money.rows.length ? (
        <dl className="mt-3 grid gap-3">
          {money.rows.map((row, index) => (
            <div key={row.label + row.amount} className="flex justify-between gap-x-4">
              <dt className="text-muted min-w-0">
                {row.label}
                {row.lines?.map((line) => (
                  <span key={line.text} className="block text-sm">
                    {line.text}
                  </span>
                ))}
              </dt>
              <dd
                className={
                  index
                    ? "shrink-0 font-medium tabular-nums"
                    : "font-display shrink-0 text-2xl font-semibold tabular-nums"
                }
              >
                {row.amount}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-muted mt-2">No earnings yet.</p>
      )}
      {money.notes.map((note) => (
        <p key={note} className="mt-3 text-sm leading-6">
          {note}
        </p>
      ))}
    </Panel>
  );
}
