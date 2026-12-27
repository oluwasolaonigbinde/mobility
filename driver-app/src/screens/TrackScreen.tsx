import { loadCampaignJourney } from "@web/lib/driver/campaign-journey-loader";
import { presentTrackStart, TRIP_UNREAD } from "@web/lib/driver/track";
import { CurrentJobProblem } from "../components/CurrentJobProblem";
import { LoadingBlocks } from "../components/Skeleton";
import { Notice } from "../components/Notice";
import { AppText } from "../components/Text";
import { useApiClients, useSession, useTrip } from "../runtime/hooks";
import { Screen } from "./Screen";
import { TripTracker } from "./TripTracker";
import { useLoad, useReloadOnFocus } from "./use-load";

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
  const problem = work?.currentJobError ? <CurrentJobProblem message={work.currentJobError} /> : null;

  let content;
  if (current || !active) {
    // Signed out, the job can't be read: a trip on this phone still shows.
    const start = work ? presentTrackStart(work) : { assignment: null, wait: TRIP_UNREAD };
    content = (
      <>
        {problem}
        <TripTracker {...start} reload={reload} />
      </>
    );
  } else if (result.state === "loading") {
    content = <LoadingBlocks heights={[144]} />;
  } else if (!work) {
    content = <Notice title={TRIP_UNREAD.heading} detail={TRIP_UNREAD.text[0]} onRetry={reload} />;
  } else {
    content = problem ?? <TripTracker {...presentTrackStart(work)} reload={reload} />;
  }

  return (
    <Screen onRefresh={active ? reload : undefined} refreshing={reloading}>
      <AppText variant="h1">Track</AppText>
      {content}
    </Screen>
  );
}
