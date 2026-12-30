import type { Metadata } from "next";
import { unstable_rethrow } from "next/navigation";
import { SignedOutPage } from "@/components/auth/auth-page";
import { buttonClass } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form-message";
import { Panel } from "@/components/ui/panel";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { APPLICATION_COPY } from "@/lib/apply/application-rules";
import { ApplicationJourney } from "./application-journey";
import { ApplyHeading } from "./apply-heading";

export const metadata: Metadata = { title: "Apply to drive", referrer: "no-referrer" };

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
    <SignedOutPage wide>
      {joining?.problem ? (
        <>
          <ApplyHeading>Apply to drive</ApplyHeading>
          <Panel className="mt-6 p-6">
            <FormMessage>{joining.problem}</FormMessage>
            {/* A full page load, so nothing of the link is kept. */}
            <a href="/apply" className={buttonClass("ghost", "mt-5 w-full")}>
              Apply without a fleet
            </a>
          </Panel>
        </>
      ) : (
        <ApplicationJourney requestedStep={step} fleet={joining?.fleet} />
      )}
    </SignedOutPage>
  );
}
