import { useRoute, type RouteProp } from "@react-navigation/native";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { paidToText } from "@web/lib/apply/application-rules";
import {
  answerBy,
  assignmentStatusMeta as statusMeta,
  canAcceptOffer,
  canLeaveJob,
  groupAssignments,
  jobCardState,
  jobDatesLine,
  jobExtension,
  jobPay,
  jobTitle,
  NO_JOBS_YET,
  OFFER_EXTENSION_NOTE,
  PAST_JOBS_SHOWN,
  pastJob,
  type DriverAssignment,
} from "@web/lib/driver/assignments";
import { Button } from "../components/Button";
import { CurrentJobProblem } from "../components/CurrentJobProblem";
import { Disclosure } from "../components/Disclosure";
import { Notice } from "../components/Notice";
import { Panel } from "../components/Panel";
import { LoadingBlocks } from "../components/Skeleton";
import { StatusChip } from "../components/StatusChip";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { loadJobs, type JobsView } from "../jobs/jobs-data";
import { useDriverLink } from "../navigation/driver-links";
import type { TabParamList } from "../navigation/types";
import { useApiClients, useSession } from "../runtime/hooks";
import { colors, figure, fonts, text } from "../theme/tokens";
import { AssignmentActions } from "./jobs/AssignmentActions";
import { InstallationPhotos } from "./jobs/InstallationPhotos";
import { JobVisual } from "./jobs/JobArtwork";
import { JobExtension } from "./jobs/JobExtension";
import { Screen } from "./Screen";
import { useLoad, useReloadOnFocus } from "./use-load";

type Ready = Extract<JobsView, { state: "ready" }>;

const ALL_JOBS = "/driver/assignments";

/**
 * The website's driver Jobs page (`driver/(portal)/assignments/page.tsx`): current
 * jobs, offers and past jobs, each current job with its photo task and its one next
 * step. A link that names one job (`assignmentId`, from `?assignment_id=`) shows
 * only that job, as the website does.
 */
export function JobsScreen() {
  const route = useRoute<RouteProp<TabParamList, "Jobs">>();
  const selected = route.params?.assignmentId;
  const { api } = useApiClients();
  const session = useSession();
  const active = session.status === "active";
  const { result, reloading, reload } = useLoad(() => loadJobs(api, selected), {
    enabled: active,
    key: selected ?? null,
  });
  useReloadOnFocus(reload);

  if (!active)
    return (
      <Screen>
        <AppText variant="h1">Jobs</AppText>
        <JobsUnavailable />
      </Screen>
    );
  if (result.state === "loading")
    return (
      <Screen>
        <LoadingBlocks />
      </Screen>
    );
  const view: JobsView = result.state === "ready" ? result.data : { state: "unavailable" };
  const one = selected && view.state === "ready" ? view.items[0] : undefined;
  return (
    <Screen onRefresh={reload} refreshing={reloading}>
      <View>
        {selected && view.state !== "missing" ? <AllJobs /> : null}
        <AppText variant="h1">{one ? jobTitle(one) : "Jobs"}</AppText>
      </View>
      <JobsContent view={view} one={one} reload={reload} />
    </Screen>
  );
}

const JobsUnavailable = ({ onRetry }: { onRetry?: () => void }) => (
  <Notice title="Your jobs couldn't be loaded" detail="Try again shortly." onRetry={onRetry} />
);

/** The website's way back from one job to the list. */
function AllJobs() {
  const openLink = useDriverLink();
  return (
    <TextLink title="← All jobs" accessibilityLabel="All jobs" onPress={() => openLink(ALL_JOBS)} style={styles.back} />
  );
}

function JobsContent({ view, one, reload }: { view: JobsView; one?: DriverAssignment; reload: () => void }) {
  const openLink = useDriverLink();
  if (view.state === "conflict") return <CurrentJobProblem message={view.message} />;
  if (view.state === "unavailable") return <JobsUnavailable onRetry={reload} />;
  if (view.state === "missing")
    return (
      <Panel style={styles.empty}>
        <AppText style={styles.center}>This job isn&apos;t on your account.</AppText>
        <Button title="See all jobs" accessibilityRole="link" onPress={() => openLink(ALL_JOBS)} />
      </Panel>
    );

  const { current, offers, past } = groupAssignments(view.items);
  const card = (a: DriverAssignment) => <JobCard key={a.id} a={a} view={view} reload={reload} />;
  const { note } = view;
  return (
    <>
      {note ? (
        <Panel>
          <AppText>{note.text}</AppText>
          {note.renew ? (
            <TextLink
              title="See your documents"
              onPress={() => openLink("/driver/profile#documents")}
              style={styles.gap2}
            />
          ) : null}
        </Panel>
      ) : view.items.length === 0 ? (
        <Panel style={styles.empty}>
          <AppText style={styles.center}>{NO_JOBS_YET}</AppText>
        </Panel>
      ) : null}
      {one ? (
        past.length ? (
          <PastJobs past={past} open />
        ) : (
          card(one)
        )
      ) : (
        <>
          {current.length ? (
            <View accessibilityLabel="Current" role="region" style={styles.section}>
              <AppText variant="h2" style={text.lg}>
                Current
              </AppText>
              {current.map(card)}
            </View>
          ) : null}
          {offers.length ? (
            <View accessibilityLabel="Offers" role="region" style={styles.section}>
              <AppText variant="h2" style={text.lg}>
                Offers
              </AppText>
              {offers.map(card)}
            </View>
          ) : null}
          {past.length ? (
            <View accessibilityLabel="Past jobs" role="region" style={styles.section}>
              <AppText variant="h2" style={text.lg}>
                Past jobs
              </AppText>
              <PastJobs past={past} />
            </View>
          ) : null}
        </>
      )}
    </>
  );
}

function JobTerms({ a }: { a: DriverAssignment }) {
  const { amount, rule } = jobPay(a);
  return (
    <View style={styles.terms}>
      <AppText style={styles.amount}>{amount}</AppText>
      {rule ? (
        <AppText variant="small" style={styles.sentence}>
          {rule}
        </AppText>
      ) : null}
      {a.paid_to ? <AppText variant="small">{paidToText(a.paid_to)}</AppText> : null}
    </View>
  );
}

function JobCard({ a, view, reload }: { a: DriverAssignment; view: Ready; reload: () => void }) {
  const openLink = useDriverLink();
  const { sentence, photos, openTrack } = jobCardState({
    a,
    evidence: view.evidence.get(a.id),
    activeId: view.activeId,
    photoStatus: view.photoStatus,
    tripsPaused: view.tripsPaused,
    now: view.now,
  });
  const offer = a.status === "offered";
  const photosDue = Boolean(photos && !photos.afterFitting);
  const canAccept = !offer || canAcceptOffer(a);
  const answer = canAccept ? answerBy(a) : null;
  return (
    <Panel>
      <View style={styles.cardHead}>
        <AppText variant="h3" style={[text.base, styles.flex]}>
          {a.campaign?.name ?? "Campaign"}
        </AppText>
        {/* A running job and an offer are named by the heading above them. */}
        {a.status === "accepted" ? (
          <StatusChip tone={statusMeta.accepted.tone} label={statusMeta.accepted.label} />
        ) : null}
      </View>
      {canAccept ? (
        <AppText variant="muted" style={styles.gap1}>
          {jobDatesLine(a)}
        </AppText>
      ) : null}
      {answer ? (
        <AppText variant="label" style={styles.gap1}>
          {answer}
        </AppText>
      ) : null}
      <AppText variant="muted" style={styles.gap1}>
        Car {a.vehicle?.plate_number ?? "—"}
      </AppText>
      {sentence ? (
        <AppText variant="small" style={[styles.sentence, styles.gap3]}>
          {sentence}
        </AppText>
      ) : null}
      <JobExtension view={jobExtension(a)} onChanged={reload} style={styles.gap4} />
      {offer ? null : (
        <InstallationPhotos a={a} requiredViews={view.policy.required_views} task={photos} onSent={reload} />
      )}
      {openTrack ? (
        <Button
          title="Open Track"
          // One main button: photos asked for now come before the next trip.
          variant={photosDue ? "ghost" : "primary"}
          size="large"
          accessibilityRole="link"
          style={styles.gap4}
          onPress={() => openLink("/driver/track")}
        />
      ) : null}
      {canAccept ? <JobTerms a={a} /> : null}
      {offer && canAccept ? (
        <AppText variant="small" style={[styles.sentence, styles.gap3]}>
          {OFFER_EXTENSION_NOTE}
        </AppText>
      ) : null}
      {canAccept ? <JobVisual a={a} /> : null}
      {offer || canLeaveJob(a) ? (
        <AssignmentActions
          assignmentId={a.id}
          campaignName={a.campaign?.name ?? "this job"}
          status={a.status}
          canAccept={canAccept}
          onChanged={reload}
        />
      ) : null}
    </Panel>
  );
}

/** Past jobs in one list, the newest first and the rest behind one button. */
function PastJobs({ past, open = false }: { past: DriverAssignment[]; open?: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? past : past.slice(0, PAST_JOBS_SHOWN);
  return (
    <Panel style={styles.past}>
      <View role="list">
        {shown.map((a, index) => (
          <PastJob key={a.id} a={a} open={open} divided={index > 0} />
        ))}
      </View>
      {shown.length < past.length ? (
        <TextLink
          title={`Show all ${past.length}`}
          role="button"
          onPress={() => setAll(true)}
          style={[styles.pastMore, styles.divider]}
        />
      ) : null}
    </Panel>
  );
}

function PastJob({ a, open, divided }: { a: DriverAssignment; open: boolean; divided: boolean }) {
  const { ended, row, facts } = pastJob(a);
  const meta = statusMeta[a.status];
  return (
    <View role="listitem" style={[styles.pastRow, divided ? styles.divider : null]}>
      <Disclosure
        open={open}
        summary={
          <View style={styles.pastSummary}>
            <View style={styles.flex}>
              <AppText variant="label">{a.campaign?.name ?? "Campaign"}</AppText>
              <AppText variant="muted">{row}</AppText>
            </View>
            {!ended ? <StatusChip tone={meta.tone} label={meta.label} /> : null}
          </View>
        }
      >
        <View style={styles.pastDetail}>
          {facts.map((fact) => (
            <AppText key={fact} variant="muted" style={styles.sentence}>
              {fact}
            </AppText>
          ))}
          <JobTerms a={a} />
        </View>
      </Disclosure>
    </View>
  );
}

const styles = StyleSheet.create({
  back: { alignSelf: "flex-start" },
  empty: { padding: 24, gap: 12, alignItems: "center" },
  center: { textAlign: "center" },
  gap1: { marginTop: 4 },
  gap2: { marginTop: 8 },
  gap3: { marginTop: 12 },
  gap4: { marginTop: 16 },
  section: { gap: 12 },
  sentence: { lineHeight: 24 },
  cardHead: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  flex: { flex: 1, minWidth: 0 },
  terms: { marginTop: 16, gap: 4 },
  amount: { ...text.base, ...figure, fontFamily: fonts.sansSemibold },
  past: { padding: 0, overflow: "hidden" },
  pastRow: { paddingHorizontal: 20, paddingVertical: 6 },
  divider: { borderTopWidth: 1, borderTopColor: colors.edge },
  pastMore: { paddingHorizontal: 20 },
  pastSummary: { flexDirection: "row", alignItems: "center", gap: 8 },
  pastDetail: { paddingBottom: 10 },
});
