import { useNavigation } from "@react-navigation/native";
import { StyleSheet, View } from "react-native";
import { TRIPS_PAUSED } from "@web/lib/driver/campaign-journey";
import { loadCampaignJourney } from "@web/lib/driver/campaign-journey-loader";
import { loadDailyEarnings } from "@web/lib/driver/daily-earnings-loader";
import { presentHomeEarnings } from "@web/lib/driver/daily-earnings";
import { PAY_DAY } from "@web/lib/driver/weekly-pay";
import { frozenJob } from "@web/lib/driver/frozen-job";
import type { ApiClient } from "../api/client";
import { Button } from "../components/Button";
import { Icon, IconTile } from "../components/Icon";
import { Notice } from "../components/Notice";
import { Panel } from "../components/Panel";
import { LoadingBlocks } from "../components/Skeleton";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { useDriverLink } from "../navigation/driver-links";
import { useApiClients, useSession, useTrip } from "../runtime/hooks";
import { colors, radius } from "../theme/tokens";
import { APP_COPY } from "./app-copy";
import { JobAreas } from "./JobAreas";
import { JobExtension } from "./jobs/JobExtension";
import { PhonePrompt } from "./PhonePrompt";
import { Screen } from "./Screen";
import { TripTracker } from "./TripTracker";
import { useFreshWhileOnline, useLoad, useReloadOnFocus } from "./use-load";

/**
 * Home's reads. `/me` goes first: as the website's FreshDriverAuthority does when
 * offline, the job and earnings are hidden unless the server answered just now.
 */
export async function loadHome(api: ApiClient) {
  const { data: me } = await api.GET("/api/v1/me");
  if (!me) throw new Error("No answer from Cardvert");
  const [work, earnings] = await Promise.all([loadCampaignJourney(api), loadDailyEarnings(api)]);
  return { firstName: me.user.full_name.split(" ")[0] ?? "", work, earnings };
}

/**
 * The website's driver Home (`driver/(portal)/page.tsx`): the greeting and factual
 * heading, the next-step card with "Your next job", the compact Start, and "Your
 * earnings" for today.
 */
export function HomeScreen() {
  const session = useSession();
  const { api } = useApiClients();
  const { state: trip } = useTrip();
  const active = session.status === "active";
  // A trip starting or ending changes what Home says, as the web page refreshes.
  const { result: loaded, reloading, reload } = useLoad(() => loadHome(api), {
    enabled: active,
    key: trip?.trip?.id ?? null,
  });
  // Today's earnings and the job are hidden on disconnect, and shown again only after
  // a fresh read, as the website's FreshDriverAuthority does.
  const result = useFreshWhileOnline(loaded, reload);
  useReloadOnFocus(reload);

  if (!active) return <LapsedHome />;
  if (result.state === "loading")
    return (
      <Screen>
        <LoadingBlocks />
      </Screen>
    );
  if (result.state === "error")
    return (
      <Screen onRefresh={reload} refreshing={reloading}>
        <Notice
          title="Reconnect to check today"
          detail="Your current job and earnings are hidden while offline."
          onRetry={reload}
        />
      </Screen>
    );
  return (
    <Screen onRefresh={reload} refreshing={reloading}>
      <HomeContent {...result.data} reload={reload} />
    </Screen>
  );
}

/** Signed out mid-trip: the trip keeps recording, so Home points at it. */
function LapsedHome() {
  const navigation = useNavigation();
  return (
    <Screen>
      <View style={styles.intro}>
        <AppText variant="h1">You’re on a trip now.</AppText>
      </View>
      <Panel>
        <AppText variant="muted">{APP_COPY.lapsedHomeDetail}</AppText>
        <View style={styles.action}>
          <Button
            title="View live trip"
            size="large"
            accessibilityRole="link"
            onPress={() => navigation.navigate("Portal", { screen: "Track" })}
          />
        </View>
      </Panel>
    </Screen>
  );
}

function HomeContent({
  firstName,
  work,
  earnings,
  reload,
}: Awaited<ReturnType<typeof loadHome>> & { reload: () => void }) {
  const navigation = useNavigation();
  const openLink = useDriverLink();
  const assignment = work.activationAssignment;
  const next =
    work.journey.steps.find((step) => step.state === "degraded") ??
    work.journey.steps.find((step) => step.state !== "complete" && step.id !== "tracking");
  const money =
    earnings.state === "ready"
      ? presentHomeEarnings(earnings.data, new Date())
      : null;
  // The note says it; there is nothing for the driver to do in Profile.
  const fleetIsNext = Boolean(work.fleetNote) && next?.id === "person_payee";
  // Said while no trip runs; the button then only carries a step that is the driver's own.
  const paused = work.tripsPaused && !work.currentTrip;
  const noOffer = next?.id === "offer" && /^No (current|campaign) offer/.test(next.title);

  const link = (title: string, href: string) => (
    <Button title={title} size="large" accessibilityRole="link" onPress={() => openLink(href)} />
  );

  let action;
  if (work.currentTrip) {
    action = (
      <Button
        title="View live trip"
        size="large"
        accessibilityRole="link"
        onPress={() => navigation.navigate("Portal", { screen: "Track" })}
      />
    );
  } else if (work.currentJobError) {
    action = link("Contact support", "/driver/help");
  } else if (work.journey.canStart && work.photoStatus === "ready") {
    action = <TripTracker assignment={work.trackerAssignment} compact />;
  } else if (paused && next?.id === "activation" && work.photoStatus === "ready") {
    action = null;
  } else if (next?.state === "degraded") {
    action = (
      <View role="status" style={styles.degraded}>
        <AppText variant="muted">
          {next.title}. {next.detail}{" "}
        </AppText>
        <TextLink
          title="Check details"
          onPress={() => openLink(next.href)}
          textStyle={styles.checkDetails}
        />
      </View>
    );
  } else {
    action = link(
      work.journey.canStart && work.photoStatus === "unavailable"
        ? "Check photo status"
        : work.photoStatus === "installation_required"
          ? "Send installation photos"
          : noOffer
            ? work.needsUsualAreas
              ? "Add where you drive"
              : "See jobs"
            : fleetIsNext
              ? "See jobs"
              : (next?.title ?? "See jobs"),
      work.photoStatus === "installation_required"
        ? `/driver/assignments#photos-${assignment?.id}`
        : noOffer && work.needsUsualAreas
          ? "/driver/profile"
          : fleetIsNext
            ? "/driver/assignments"
            : (next?.href ?? "/driver/assignments"),
    );
  }

  return (
    <>
      <View style={styles.intro}>
        <AppText variant="label" style={styles.hello}>
          Hello, {firstName}
        </AppText>
        <AppText variant="h1">
          {work.currentTrip
            ? "You’re on a trip now."
            : assignment
              ? "Here’s your current job."
              : noOffer
                ? "No job yet."
                : "Here’s your next step."}
        </AppText>
      </View>
      <Panel>
        <AppText variant="h2">{assignment?.campaignName ?? "Your next job"}</AppText>
        {assignment ? (
          <View style={styles.plate}>
            <Icon name="car" size={16} />
            <AppText variant="small">Car {assignment.plateNumber}</AppText>
          </View>
        ) : null}
        {noOffer ? (
          <>
            <AppText style={styles.waiting}>
              {work.needsUsualAreas
                ? "Add where you usually drive so Terrax Media can find a job for you."
                : "You’re all set. We’ll message you when a job is ready."}
            </AppText>
            <AppText style={styles.waiting}>Pay starts only once a campaign is running on your car.</AppText>
            <View style={styles.done}>
              {work.journey.steps
                .filter(
                  (step) =>
                    step.state === "complete" &&
                    ["application", "person_payee", "vehicle"].includes(step.id),
                )
                .map((step) => (
                  <View key={step.id} style={styles.doneRow}>
                    <View style={styles.check}>
                      <Icon name="check" size={16} color={colors.green} />
                    </View>
                    <AppText variant="small" style={styles.flex}>
                      {step.id === "application"
                        ? "Your driver account is active"
                        : step.id === "vehicle"
                          ? "Your car is approved"
                          : "Your details are approved"}
                    </AppText>
                  </View>
                ))}
            </View>
          </>
        ) : null}
        {assignment ? (
          <JobAreas
            job={work.visualAssignment?.id === assignment.id ? work.visualAssignment.job : frozenJob(null)}
          />
        ) : null}
        <JobExtension view={work.extension} onChanged={reload} />
        {work.fleetNote ? <AppText style={styles.waiting}>{work.fleetNote}</AppText> : null}
        {paused ? <AppText style={styles.waiting}>{TRIPS_PAUSED}</AppText> : null}
        {work.currentJobError ? (
          <AppText role="alert" variant="muted" style={styles.jobError}>
            {work.currentJobError}
          </AppText>
        ) : null}
        {action ? <View style={styles.action}>{action}</View> : null}
      </Panel>
      {money === null ? (
        <Notice
          title="Today’s earnings unavailable"
          detail="Try again to check your complete earnings history."
          onRetry={reload}
        />
      ) : (
        <Panel>
          <View style={styles.moneyHeading}>
            <IconTile name="wallet" tone="gold" />
            <AppText variant="label" style={styles.moneyTitle}>
              Your earnings
            </AppText>
          </View>
          {money.today.length ? (
            money.today.map((day) => (
              <View key={day.currency}>
                <AppText variant="h1">{day.headline}</AppText>
                {day.lines.map((line) => (
                  <AppText key={line.text} style={styles.mutedBase}>
                    {line.text}
                  </AppText>
                ))}
              </View>
            ))
          ) : (
            money.headlines.map((headline) => (
              <AppText key={headline} variant="h1">
                {headline}
              </AppText>
            ))
          )}
          {money.notes.map((note) => (
            <AppText key={note} style={[styles.mutedBase, styles.gap3]}>
              {note}
            </AppText>
          ))}
          <AppText variant="muted" style={styles.gap3}>
            {PAY_DAY}
          </AppText>
          <TextLink title="Earnings" onPress={() => openLink("/driver/earnings")} textStyle={styles.earningsLink} />
        </Panel>
      )}
      <PhonePrompt />
    </>
  );
}

const styles = StyleSheet.create({
  intro: { paddingTop: 12, paddingBottom: 20 },
  hello: { fontSize: 16, lineHeight: 24, marginBottom: 4 },
  plate: {
    marginTop: 12,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderColor: colors.edge,
    borderRadius: radius.full,
    backgroundColor: "#ffffff",
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  waiting: { marginTop: 12 },
  done: { marginTop: 16, gap: 12 },
  doneRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  check: { borderRadius: radius.full, backgroundColor: "#e3f4dd", padding: 4 },
  flex: { flex: 1 },
  jobError: { marginTop: 12 },
  action: { marginTop: 20 },
  degraded: { flexDirection: "row", flexWrap: "wrap", alignItems: "center" },
  checkDetails: { color: colors.green, fontWeight: "600" },
  moneyHeading: { marginBottom: 16, flexDirection: "row", alignItems: "center", gap: 12 },
  moneyTitle: { fontSize: 16, lineHeight: 24 },
  mutedBase: { fontSize: 16, lineHeight: 24, color: colors.muted, marginTop: 4 },
  gap3: { marginTop: 12 },
  earningsLink: { fontSize: 16, lineHeight: 24 },
});
