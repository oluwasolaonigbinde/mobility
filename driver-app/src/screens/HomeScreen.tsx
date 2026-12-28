import { useNavigation } from "@react-navigation/native";
import { StyleSheet, View } from "react-native";
import { loadCampaignJourney } from "@web/lib/driver/campaign-journey-loader";
import { loadDailyEarnings } from "@web/lib/driver/daily-earnings-loader";
import { presentHomeEarnings, type HomeEarnings } from "@web/lib/driver/daily-earnings";
import { frozenJob } from "@web/lib/driver/frozen-job";
import { presentHomeWork } from "@web/lib/driver/home";
import type { ApiClient } from "../api/client";
import { Button } from "../components/Button";
import { Notice } from "../components/Notice";
import { Panel } from "../components/Panel";
import { LoadingBlocks } from "../components/Skeleton";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { useDriverLink } from "../navigation/driver-links";
import { useApiClients, useSession, useTrip } from "../runtime/hooks";
import { colors, fonts } from "../theme/tokens";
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

/** The website's driver Home (`driver/(portal)/page.tsx`): the job, what to do now, and earnings. */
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
          title="You're offline"
          detail="Your job and earnings show again once you reconnect."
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
  const openLink = useDriverLink();
  const { job, heading, text, alert, start, action, phoneSetup, offer } = presentHomeWork(work);
  return (
    <>
      <View style={styles.intro}>
        <AppText variant="h1">Hello, {firstName}</AppText>
      </View>
      <Panel style={styles.card}>
        <View style={styles.words}>
          <AppText variant="h2">{heading}</AppText>
          {job ? <AppText style={styles.muted}>Car {job.plateNumber}</AppText> : null}
          {text.filter(Boolean).map((line) => (
            <AppText key={line}>{line}</AppText>
          ))}
          {alert ? <AppText role="alert">{alert}</AppText> : null}
        </View>
        {start ? (
          <TripTracker assignment={work.trackerAssignment} compact />
        ) : action ? (
          <Button
            title={action.label}
            size="large"
            accessibilityRole="link"
            // "Try again" is Home's own address: read it again where the driver is.
            onPress={() => (action.href === "/driver" ? reload() : openLink(action.href))}
          />
        ) : null}
        <JobExtension view={work.extension} onChanged={reload} />
        {job ? (
          <JobAreas
            job={work.visualAssignment?.id === job.id ? work.visualAssignment.job : frozenJob(null)}
          />
        ) : null}
      </Panel>
      {offer ? (
        <Panel style={styles.offer}>
          <AppText style={styles.label}>{offer.title}</AppText>
          <TextLink title={offer.action.label} onPress={() => openLink(offer.action.href)} textStyle={styles.seeAll} />
        </Panel>
      ) : null}
      {earnings.state === "ready" ? (
        <Earnings
          money={presentHomeEarnings(earnings.data, new Date())}
          // The card above already has the way there.
          asked={action?.href}
          openLink={openLink}
        />
      ) : (
        <Notice title="Your earnings couldn't be loaded." onRetry={reload} />
      )}
      {phoneSetup ? <PhonePrompt /> : null}
    </>
  );
}

function Earnings({
  money,
  asked,
  openLink,
}: {
  money: HomeEarnings;
  asked?: string;
  openLink: (href: string) => void;
}) {
  const bank = money.bankNeeded;
  return (
    <Panel>
      <View style={styles.earningsHead}>
        <AppText variant="h2">Earnings</AppText>
        <TextLink title="See all" onPress={() => openLink("/driver/earnings")} textStyle={styles.seeAll} />
      </View>
      {money.rows.length ? (
        money.rows.map((row, index) => (
          <View key={row.label + row.amount} style={styles.row}>
            <View style={styles.label}>
              <AppText style={styles.muted}>{row.label}</AppText>
              {row.lines?.map((line) => (
                <AppText key={line.text} variant="muted">
                  {line.text}
                </AppText>
              ))}
            </View>
            <AppText variant={index ? "body" : "h1"} style={[styles.figure, index ? styles.amount : null]}>
              {row.amount}
            </AppText>
          </View>
        ))
      ) : (
        <AppText style={styles.empty}>No earnings yet.</AppText>
      )}
      {money.notes.map((note) => (
        <AppText key={note} variant="small" style={styles.note}>
          {note}
        </AppText>
      ))}
      {bank ? (
        <>
          <AppText variant="small" style={[styles.note, styles.warning]}>
            {bank.text}
          </AppText>
          {bank.link.href === asked ? null : (
            <TextLink title={bank.link.label} onPress={() => openLink(bank.link.href)} style={styles.link} />
          )}
        </>
      ) : null}
    </Panel>
  );
}

const styles = StyleSheet.create({
  intro: { paddingTop: 12, paddingBottom: 8 },
  card: { gap: 20 },
  words: { gap: 8 },
  offer: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 16, paddingVertical: 8 },
  action: { marginTop: 20 },
  muted: { color: colors.muted },
  empty: { color: colors.muted, marginTop: 8 },
  // The 44-point "See all" doesn't push the heading down.
  earningsHead: {
    marginVertical: -8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
  },
  seeAll: { fontSize: 16, lineHeight: 24 },
  row: {
    marginTop: 12,
    flexDirection: "row",
    justifyContent: "space-between",
    columnGap: 16,
  },
  label: { flexShrink: 1 },
  figure: { flexShrink: 0 },
  amount: { fontFamily: fonts.sansMedium },
  note: { marginTop: 12, lineHeight: 24 },
  warning: { color: colors.coral },
  link: { alignSelf: "flex-start" },
});
