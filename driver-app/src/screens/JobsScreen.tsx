import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import { StyleSheet, View } from "react-native";
import { paidToText } from "@web/lib/apply/application-rules";
import {
  assignmentStatusMeta as statusMeta,
  canLeaveJob,
  groupAssignments,
  jobCardState,
  jobDatesLine,
  jobExtension,
  jobPayLine,
  OFFER_EXTENSION_NOTE,
  pastJobDates,
  type DriverAssignment,
} from "@web/lib/driver/assignments";
import { frozenJob } from "@web/lib/driver/frozen-job";
import { Button } from "../components/Button";
import { Disclosure } from "../components/Disclosure";
import { Icon } from "../components/Icon";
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
import { colors, fonts, radius, text } from "../theme/tokens";
import { AssignmentActions } from "./jobs/AssignmentActions";
import { InstallationPhotos } from "./jobs/InstallationPhotos";
import { JobVisual } from "./jobs/JobArtwork";
import { JobExtension } from "./jobs/JobExtension";
import { Screen } from "./Screen";
import { useLoad, useReloadOnFocus } from "./use-load";

type Ready = Extract<JobsView, { state: "ready" }>;

const FIRST_UNAVAILABLE = {
  title: "Your jobs can't be shown",
  detail: "Cardvert couldn't load your current or finished jobs. Try again shortly.",
};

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
        <Notice {...FIRST_UNAVAILABLE} />
      </Screen>
    );
  if (result.state === "loading")
    return (
      <Screen>
        <LoadingBlocks />
      </Screen>
    );
  const view: JobsView =
    result.state === "ready" ? result.data : { state: "unavailable", ...FIRST_UNAVAILABLE };
  return (
    <Screen onRefresh={reload} refreshing={reloading}>
      <JobsContent view={view} reload={reload} />
    </Screen>
  );
}

function JobsContent({ view, reload }: { view: JobsView; reload: () => void }) {
  const openLink = useDriverLink();
  if (view.state === "conflict")
    return (
      <Panel>
        <AppText role="alert">{view.message}</AppText>
        <TextLink title="Contact support" onPress={() => openLink("/driver/help")} textStyle={styles.support} />
      </Panel>
    );
  if (view.state === "unavailable")
    return view.title === "Photo status is unavailable" ? (
      <Notice title={view.title} detail={view.detail} onRetry={reload} />
    ) : (
      <>
        <AppText variant="h1">Jobs</AppText>
        <Notice title={view.title} detail={view.detail} onRetry={reload} />
      </>
    );

  const { current, offers, past } = groupAssignments(view.items);
  const card = (a: DriverAssignment) => <JobCard key={a.id} a={a} view={view} reload={reload} />;
  return (
    <>
      <AppText variant="h1">Jobs</AppText>
      {view.fleetNote ? (
        <Panel>
          <AppText>{view.fleetNote}</AppText>
        </Panel>
      ) : null}
      {view.items.length === 0 ? (
        <Panel style={styles.empty}>
          <AppText variant="label" style={styles.center}>
            No jobs yet
          </AppText>
          <AppText variant="muted" style={[styles.center, styles.gap1]}>
            Job offers appear here once Terrax Media assigns your car.
          </AppText>
        </Panel>
      ) : null}
      {current.length ? (
        <View accessibilityLabel="Current" role="region" style={styles.section}>
          <AppText variant="h2" style={styles.sectionTitle}>
            Current
          </AppText>
          {current.map(card)}
        </View>
      ) : null}
      {offers.length ? (
        <View accessibilityLabel="Offers" role="region" style={styles.section}>
          <AppText variant="h2" style={styles.sectionTitle}>
            Offers
          </AppText>
          {offers.map(card)}
        </View>
      ) : null}
      {past.length ? (
        <View accessibilityLabel="Past jobs" role="region" style={styles.section}>
          <AppText variant="h2" style={styles.sectionTitle}>
            Past jobs
          </AppText>
          <View role="list" style={styles.pastList}>
            {past.map((a) => (
              <PastJob key={a.id} a={a} />
            ))}
          </View>
        </View>
      ) : null}
    </>
  );
}

function JobTerms({ a }: { a: DriverAssignment }) {
  return (
    <>
      <View style={styles.terms}>
        <Icon name="wallet" />
        <AppText style={styles.termsText}>{jobPayLine(a)}</AppText>
      </View>
      {a.paid_to ? (
        <AppText variant="small" style={styles.gap1}>
          {paidToText(a.paid_to)}
        </AppText>
      ) : null}
    </>
  );
}

function JobCard({ a, view, reload }: { a: DriverAssignment; view: Ready; reload: () => void }) {
  const navigation = useNavigation();
  const evidence = view.evidence.get(a.id);
  const { sentence, readyToDrive } = jobCardState({
    a,
    policy: view.policy,
    evidence,
    activeId: view.activeId,
    photoStatus: view.photoStatus,
    now: view.now,
  });
  const meta = statusMeta[a.status];
  const actions = (
    <AssignmentActions
      assignmentId={a.id}
      campaignName={a.campaign?.name ?? "this job"}
      status={a.status}
      canAccept={a.status === "active" ? undefined : Boolean(a.offer_terms && a.offer_terms_sha256)}
      onChanged={reload}
    />
  );
  return (
    <Panel>
      <View style={styles.sentence}>
        <AppText variant="small" style={styles.sentenceText}>
          {sentence}
        </AppText>
      </View>
      <View style={styles.cardHead}>
        <View style={styles.flex}>
          <AppText variant="h3" style={styles.cardTitle}>
            {a.campaign?.name ?? "Campaign"}
          </AppText>
          <AppText variant="muted" style={styles.gap1}>
            {jobDatesLine(a)}
          </AppText>
          <AppText variant="muted" style={styles.gapHalf}>
            Car {a.vehicle?.plate_number ?? "—"}
          </AppText>
        </View>
        {/* Every card under Offers is an offer; the heading already says so. */}
        {a.status !== "offered" ? <StatusChip tone={meta.tone} label={meta.label} /> : null}
      </View>
      <JobTerms a={a} />
      <JobExtension view={jobExtension(a)} onChanged={reload} />
      {a.status === "offered" ? (
        <AppText variant="small" style={styles.gap3}>
          {OFFER_EXTENSION_NOTE}
        </AppText>
      ) : null}
      <JobVisual
        job={frozenJob(a.offer_terms)}
        assignmentId={["offered", "accepted", "active"].includes(a.status) ? a.id : undefined}
      />
      <InstallationPhotos
        assignmentId={a.id}
        status={a.status}
        requiredViews={view.policy.required_views}
        latestEvidenceStatus={evidence?.status}
        rejectionReason={evidence?.rejection_reason ?? undefined}
        approvedUntil={evidence?.approved_until ?? undefined}
        onSent={reload}
      />
      {readyToDrive ? (
        <Button
          title="Go to the Home tab →"
          size="large"
          accessibilityRole="link"
          style={styles.gap4}
          onPress={() => navigation.navigate("Portal", { screen: "Home" })}
        />
      ) : null}
      {canLeaveJob(a) ? (
        <Disclosure summary="Job options" style={styles.options}>
          {actions}
        </Disclosure>
      ) : ["active", "accepted", "finished"].includes(a.status) ? null : (
        actions
      )}
    </Panel>
  );
}

function PastJob({ a }: { a: DriverAssignment }) {
  const { ended, summary, detail } = pastJobDates(a);
  const meta = statusMeta[a.status];
  return (
    <View role="listitem" style={styles.past}>
      <Disclosure
        summary={
          <View style={styles.pastSummary}>
            <View style={styles.flex}>
              <AppText variant="label">{a.campaign?.name ?? "Campaign"}</AppText>
              <AppText style={styles.pastLine}>
                {summary} · Car {a.vehicle?.plate_number ?? "—"}
              </AppText>
            </View>
            {!ended ? <StatusChip tone={meta.tone} label={meta.label} /> : null}
          </View>
        }
      >
        <View style={styles.pastDetail}>
          <AppText variant="muted">{detail}</AppText>
          <JobTerms a={a} />
        </View>
      </Disclosure>
    </View>
  );
}

const styles = StyleSheet.create({
  support: { color: colors.green, fontFamily: fonts.sansSemibold },
  empty: { padding: 24 },
  center: { textAlign: "center" },
  gap1: { marginTop: 4 },
  gapHalf: { marginTop: 2 },
  gap3: { marginTop: 12 },
  gap4: { marginTop: 16 },
  section: { gap: 12 },
  sectionTitle: { ...text.lg },
  pastList: { gap: 8 },
  sentence: { marginBottom: 16, borderRadius: 12, backgroundColor: "#f0f7ed", padding: 12 },
  sentenceText: { lineHeight: 24 },
  cardHead: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  flex: { flex: 1, minWidth: 0 },
  cardTitle: { ...text.base },
  terms: { marginTop: 12, flexDirection: "row", alignItems: "center", gap: 8 },
  termsText: { ...text.base, flexShrink: 1, fontFamily: fonts.sansSemibold },
  options: { marginTop: 16, borderTopWidth: 1, borderTopColor: colors.edge, paddingTop: 4 },
  past: { borderWidth: 1, borderColor: colors.edge, borderRadius: radius.lg, backgroundColor: colors.panel },
  pastSummary: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  pastLine: { ...text.xs, color: colors.muted },
  pastDetail: { borderTopWidth: 1, borderTopColor: colors.edge, paddingHorizontal: 16, paddingBottom: 16, paddingTop: 4 },
});
