import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/current-user";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { Panel } from "@/components/ui/panel";
import { DriverDataUnavailable } from "@/components/driver/data-unavailable";
import { FreshDriverAuthority } from "@/components/driver/fresh-authority";
import { PhonePrompt } from "@/components/driver/phone-prompt";
import { TRIPS_PAUSED } from "@/lib/driver/campaign-journey";
import { loadDriverCampaignJourney } from "@/lib/driver/load-campaign-journey";
import { loadDailyEarnings } from "@/lib/driver/load-daily-earnings";
import { presentHomeEarnings } from "@/lib/driver/daily-earnings";
import { PAY_DAY } from "@/lib/driver/weekly-pay";
import { TripTracker } from "./track/trip-tracker";
import { JobExtension } from "@/components/driver/job-extension";
import { JobVisual } from "@/components/driver/job-visual";
import { VanPreview } from "@/components/brand/van-preview";
import { IconTile, PortalIcon } from "@/components/brand/portal-icon";

export const metadata: Metadata = { title: "Home" };
const actionClass =
  "bg-amber text-accent-ink inline-flex h-14 w-full items-center justify-center rounded-lg text-base font-medium";

export default async function DriverHomePage() {
  const me = await requireRole("driver");
  const api = createApiClient(await getSessionToken());
  const [work, earnings] = await Promise.all([loadDriverCampaignJourney(), loadDailyEarnings(api)]);
  if (earnings.state === "auth") redirect("/login");
  const assignment = work.activationAssignment;
  const next =
    work.journey.steps.find((step) => step.state === "degraded") ??
    work.journey.steps.find((step) => step.state !== "complete" && step.id !== "tracking");
  const money = earnings.state === "ready" ? presentHomeEarnings(earnings.data, new Date()) : null;
  // The note says it; there is nothing for the driver to do in Profile.
  const fleetIsNext = Boolean(work.fleetNote) && next?.id === "person_payee";
  // Said while no trip runs; the button then only carries a step that is the driver's own.
  const paused = work.tripsPaused && !work.currentTrip;
  const noOffer = next?.id === "offer" && /^No (current|campaign) offer/.test(next.title);
  return (
    <FreshDriverAuthority
      refreshKey={crypto.randomUUID()}
      title="Reconnect to check today"
      detail="Your current job and earnings are hidden while offline."
      retryHref="/driver"
    >
      <div className="animate-rise flex flex-col gap-4">
        <div className="pt-3 pb-5">
          <p className="text-ink mb-1 text-base font-medium">
            Hello, {me.user.full_name.split(" ")[0]}
          </p>
          <h1 className="font-display text-2xl font-semibold">
            {work.currentTrip
              ? "You’re on a trip now."
              : assignment
                ? "Here’s your current job."
                : noOffer
                  ? "No job yet."
                  : "Here’s your next step."}
          </h1>
        </div>
        <Panel className="p-5">
          {noOffer ? (
            <div className="-mx-5 -mt-5 mb-5 h-48 overflow-hidden rounded-t-[1.25rem]">
              <VanPreview terrax label="Terrax Media van illustration" />
            </div>
          ) : null}
          <h2 className="font-display text-xl font-semibold">
            {assignment?.campaignName ?? "Your next job"}
          </h2>
          {assignment ? (
            <p className="text-ink border-edge mt-3 inline-flex items-center gap-2 rounded-full border bg-white px-3 py-1.5 text-sm">
              <PortalIcon name="car" className="size-4" />
              Car {assignment.plateNumber}
            </p>
          ) : null}
          {noOffer ? (
            <>
              <p className="text-ink mt-3 text-base leading-6">
                {work.needsUsualAreas
                  ? "Add where you usually drive so Terrax Media can find a job for you."
                  : "You’re all set. We’ll message you when a job is ready."}
              </p>
              <p className="text-ink mt-3 text-base leading-6">
                Pay starts only once a campaign is running on your car.
              </p>
              <ul className="mt-4 grid gap-3 text-sm">
                {work.journey.steps
                  .filter(
                    (step) =>
                      step.state === "complete" &&
                      ["application", "person_payee", "vehicle"].includes(step.id),
                  )
                  .map((step) => (
                    <li key={step.id} className="flex items-center gap-3">
                      <span className="text-green rounded-full bg-[#e3f4dd] p-1">
                        <PortalIcon name="check" className="size-4" />
                      </span>
                      {step.id === "application"
                        ? "Your driver account is active"
                        : step.id === "vehicle"
                          ? "Your car is approved"
                          : "Your details are approved"}
                    </li>
                  ))}
              </ul>
            </>
          ) : null}
          {paused ? <p className="mt-3 text-base leading-6">{TRIPS_PAUSED}</p> : null}
          {assignment ? (
            <JobVisual
              compact
              visual={work.visualAssignment?.id === assignment.id ? work.visualAssignment : null}
            />
          ) : null}
          <JobExtension view={work.extension} />
          {work.fleetNote ? <p className="mt-3 text-base leading-6">{work.fleetNote}</p> : null}
          {work.currentJobError ? (
            <p className="text-muted mt-3 text-sm" role="alert">
              {work.currentJobError}
            </p>
          ) : null}
          <div className="mt-5">
            {work.currentTrip ? (
              <Link href="/driver/track" className={actionClass}>
                View live trip
              </Link>
            ) : work.currentJobError ? (
              <Link href="/driver/help" className={actionClass}>
                Contact support
              </Link>
            ) : work.journey.canStart && work.photoStatus === "ready" ? (
              <TripTracker
                assignment={work.trackerAssignment}
                initialTrip={null}
                driverId={me.user.id}
                compact
              />
            ) : paused &&
              next?.id === "activation" &&
              work.photoStatus === "ready" ? null : next?.state === "degraded" ? (
              <p className="text-muted text-sm" role="status">
                {next.title}. {next.detail}{" "}
                <Link href={next.href} className="text-green font-semibold">
                  Check details
                </Link>
              </p>
            ) : (
              <Link
                href={
                  work.photoStatus === "installation_required"
                    ? `/driver/assignments#photos-${assignment?.id}`
                    : noOffer && work.needsUsualAreas
                      ? "/driver/profile"
                      : fleetIsNext
                        ? "/driver/assignments"
                        : (next?.href ?? "/driver/assignments")
                }
                className={actionClass}
              >
                {work.journey.canStart && work.photoStatus === "unavailable"
                  ? "Check photo status"
                  : work.photoStatus === "installation_required"
                    ? "Send installation photos"
                    : noOffer
                      ? work.needsUsualAreas
                        ? "Add where you drive"
                        : "See jobs"
                      : fleetIsNext
                        ? "See jobs"
                        : (next?.title ?? "See jobs")}
              </Link>
            )}
          </div>
        </Panel>
        {money === null ? (
          <DriverDataUnavailable
            title="Today’s earnings unavailable"
            detail="Try again to check your complete earnings history."
            retryHref="/driver"
          />
        ) : (
          <Panel className="p-5">
            <div className="mb-4 flex items-center gap-3">
              <IconTile name="wallet" tone="gold" />
              <h2 className="font-semibold">Your earnings</h2>
            </div>
            {money.today.length
              ? money.today.map((day) => (
                  <div key={day.currency}>
                    <p className="font-display text-2xl font-semibold">{day.headline}</p>
                    {day.lines.map((line) => (
                      <p key={line.text} className="text-muted mt-1 text-base">
                        {line.text}
                      </p>
                    ))}
                  </div>
                ))
              : money.headlines.map((headline) => (
                  <p key={headline} className="font-display text-2xl font-semibold">
                    {headline}
                  </p>
                ))}
            {money.notes.map((note) => (
              <p key={note} className="text-muted mt-3 text-base">
                {note}
              </p>
            ))}
            <p className="text-muted mt-3 text-sm">{PAY_DAY}</p>
            <Link
              href="/driver/earnings"
              className="text-amber mt-3 inline-block text-base font-medium"
            >
              Earnings
            </Link>
          </Panel>
        )}
        <PhonePrompt driverId={me.user.id} />
      </div>
    </FreshDriverAuthority>
  );
}
