import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { PAY_DAY } from "@/lib/driver/weekly-pay";
import { Panel } from "@/components/ui/panel";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { APPLICATION_COPY } from "@/lib/apply/application-rules";
import { ApplicationJourney } from "./application-journey";

export const metadata = { title: "Driver application", referrer: "no-referrer" as const };
/** The fleet a joining link belongs to, or why it can't be used now. */
async function readJoiningFleet(code: string) {
  try {
    const { data } = await createApiClient().GET("/api/v1/auth/fleets/{join_code}", {
      params: { path: { join_code: code } },
    });
    if (data) return { fleet: { code, name: data.name } };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError && error.status === 404)
      return { problem: APPLICATION_COPY.joiningLinkDead };
  }
  return { problem: APPLICATION_COPY.joiningLinkUnread };
}

export default async function DriverApplicationPage({
  searchParams,
}: {
  searchParams: Promise<{ step?: string; fleet?: string | string[] }>;
}) {
  const { step, fleet: code } = await searchParams;
  const joining = typeof code === "string" && code ? await readJoiningFleet(code) : undefined;
  return (
    <main className="bg-atmosphere flex-1 p-6 md:p-10">
      <div className="mx-auto w-full max-w-5xl">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-4xl font-semibold">Apply to drive</h1>
            <p className="text-muted mt-3 max-w-xl">
              Tell us about yourself and your car. We’ll guide you through the checks.
            </p>
            <p className="text-ink mt-3 max-w-xl">
              There is no waiting list. We accept you once your details, documents and car pass our
              checks. Pay starts only once a campaign is running on your car. {PAY_DAY}
            </p>
          </div>
          <div className="flex flex-col gap-2 text-sm">
            <Link href="/login" className="text-green underline">
              Already have a driver account? Sign in
            </Link>
            <Link href="/register/fleet" className="text-green underline">
              Do you own a fleet? Register it
            </Link>
          </div>
        </div>
        {joining?.problem ? (
          <Panel className="p-6">
            <p role="alert">{joining.problem}</p>
            <a href="/apply" className="text-green mt-3 inline-block text-sm underline">
              Apply without a fleet
            </a>
          </Panel>
        ) : (
          <ApplicationJourney requestedStep={step} fleet={joining?.fleet} />
        )}
      </div>
    </main>
  );
}
