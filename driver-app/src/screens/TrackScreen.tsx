import { loadCampaignJourney } from "@web/lib/driver/campaign-journey-loader";
import { LoadingBlocks } from "../components/Skeleton";
import { Notice } from "../components/Notice";
import { AppText } from "../components/Text";
import { useApiClients, useSession, useTrip } from "../runtime/hooks";
import { useReloadOnFocus } from "./HomeScreen";
import { Screen } from "./Screen";
import { TripTracker } from "./TripTracker";
import { useLoad } from "./use-load";

/**
 * The website's Track page (`driver/(portal)/track/page.tsx`): the heading, the
 * live-job conflict, and the tracker. A trip already on this phone is shown straight
 * away, also while signed out or offline; the job read only adds the Start details.
 */
export function TrackScreen() {
  const session = useSession();
  const { api } = useApiClients();
  const { state } = useTrip();
  const active = session.status === "active";
  const current = state?.trip ?? null;
  const { result, reloading, reload } = useLoad(() => loadCampaignJourney(api), {
    enabled: active,
    key: current?.id ?? null,
  });
  useReloadOnFocus(reload);
  const work = result.state === "ready" ? result.data : null;

  let content;
  if (current || !active) {
    content = (
      <>
        {work?.currentJobError ? <AppText role="alert">{work.currentJobError}</AppText> : null}
        <TripTracker
          assignment={work?.trackerAssignment ?? null}
          pausedCampaignName={work?.activationAssignment?.campaignName}
        />
      </>
    );
  } else if (result.state === "loading") {
    content = <LoadingBlocks heights={[144]} />;
  } else if (!work) {
    content = (
      <Notice
        title="Trip status unavailable"
        detail="Cardvert can't tell whether a trip is already running, so Start is paused."
        onRetry={reload}
      />
    );
  } else {
    content = (
      <>
        {work.currentJobError ? <AppText role="alert">{work.currentJobError}</AppText> : null}
        {!work.currentJobError ? (
          <TripTracker
            assignment={work.trackerAssignment}
            startUnavailableMessage={
              work.journey.steps.find((step) => step.state !== "complete" && step.id !== "tracking")
                ?.title ?? "Check Jobs before starting."
            }
            pausedCampaignName={work.activationAssignment?.campaignName}
          />
        ) : null}
      </>
    );
  }

  return (
    <Screen onRefresh={active ? reload : undefined} refreshing={reloading}>
      <AppText variant="h1">Track</AppText>
      {content}
    </Screen>
  );
}
