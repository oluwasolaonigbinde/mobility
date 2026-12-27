import { useNavigation, useRoute, type NavigationProp, type RouteProp } from "@react-navigation/native";
import { StyleSheet, View } from "react-native";
import { presentFraudHold, presentTripEarnings } from "@web/lib/driver/earnings-views";
import { FULL_WEEK_NOTE, PAY_DAY } from "@web/lib/driver/weekly-pay";
import { Button } from "../components/Button";
import { Notice } from "../components/Notice";
import { Panel } from "../components/Panel";
import { LoadingBlocks } from "../components/Skeleton";
import { StatusChip } from "../components/StatusChip";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { loadTrip } from "../earnings/earnings-data";
import type { EarningsStackParamList } from "../navigation/types";
import { useApiClients, useSession } from "../runtime/hooks";
import { colors, figure, fonts, radius, text } from "../theme/tokens";
import { DisputeForm } from "./earnings/DisputeForm";
import { Screen } from "./Screen";
import { useFreshWhileOnline, useLoad, useReloadOnFocus } from "./use-load";

const PAY_UNAVAILABLE = "We couldn't load this trip's pay. Try again shortly.";

/**
 * The website's trip earnings page (`driver/(portal)/earnings/trips/[tripId]`): what
 * the trip earned, each trip check with its updates and dispute, the time counted
 * per Lagos day, the time that didn't count, and the trip's pay entries. The reads
 * and every figure, date and label are the website's own (`loadTripEarnings`,
 * `presentTripEarnings`, `presentFraudHold`). Pay is never shown without the holds.
 */
export function TripEarningsScreen() {
  const { tripId } = useRoute<RouteProp<EarningsStackParamList, "TripEarnings">>().params;
  const { api } = useApiClients();
  const session = useSession();
  const active = session.status === "active";
  const { result: loaded, reloading, reload } = useLoad(() => loadTrip(api, tripId), { enabled: active, key: tripId });
  const result = useFreshWhileOnline(loaded, reload);
  useReloadOnFocus(reload);

  let body;
  if (!active) body = <Notice title="Trip earnings are unavailable" detail={PAY_UNAVAILABLE} />;
  else if (result.state === "loading") body = <LoadingBlocks heights={[128, 176, 144]} />;
  else if (result.state === "error")
    body = (
      <Notice title="You're offline" detail="Reconnect to see this trip's pay." onRetry={reload} />
    );
  else if (result.data.state === "missing") return <TripNotFound />;
  else if (result.data.state !== "ready")
    body = (
      <Notice
        title={
          result.data.state === "holds_unavailable"
            ? "Trip check status is unavailable"
            : "Trip earnings are unavailable"
        }
        detail={PAY_UNAVAILABLE}
        onRetry={reload}
      />
    );
  else
    body = (
      <TripContent
        tripId={tripId}
        trip={presentTripEarnings(result.data.breakdown)}
        holds={result.data.holds.map(presentFraudHold)}
        reload={reload}
      />
    );

  return (
    <Screen onRefresh={active ? reload : undefined} refreshing={reloading}>
      <TripHeading />
      {body}
    </Screen>
  );
}

function TripHeading() {
  const navigation = useNavigation<NavigationProp<EarningsStackParamList>>();
  return (
    <View>
      <TextLink
        title="← Earnings"
        onPress={() => navigation.navigate("EarningsList")}
        style={styles.back}
        textStyle={styles.backText}
      />
      <AppText variant="h1">Trip earnings</AppText>
    </View>
  );
}

/** The website's 404 page, as `notFound()` shows it for another driver's or a missing trip. */
function TripNotFound() {
  const navigation = useNavigation();
  return (
    <Screen>
      <Panel style={styles.notFound}>
        <AppText variant="micro" style={styles.center}>
          404
        </AppText>
        <AppText variant="h1" style={[styles.center, styles.gap2]}>
          Page not found
        </AppText>
        <AppText variant="muted" style={[styles.center, styles.gap3]}>
          This page doesn&apos;t exist — or you don&apos;t have access to it.
        </AppText>
        <Button
          title="Back to Cardvert"
          accessibilityRole="link"
          style={styles.gap6}
          onPress={() => navigation.navigate("Portal", { screen: "Home" })}
        />
      </Panel>
    </Screen>
  );
}

type Trip = ReturnType<typeof presentTripEarnings>;
type Hold = ReturnType<typeof presentFraudHold>;

function TripContent({
  tripId,
  trip,
  holds,
  reload,
}: {
  tripId: string;
  trip: Trip;
  holds: Hold[];
  reload: () => void;
}) {
  return (
    <>
      <Panel>
        <AppText style={styles.micro}>This trip earned</AppText>
        <AppText style={styles.amount}>{trip.amount}</AppText>
        {trip.lines.map((line) => (
          <AppText key={line.text} style={[styles.line, line.tone === "paid" ? styles.paid : null]}>
            {line.text}
          </AppText>
        ))}
        {trip.deductionNote ? <AppText style={[styles.note, styles.gap2]}>{trip.deductionNote}</AppText> : null}
        {trip.recomputed ? (
          <AppText style={[styles.note, styles.gap2]}>
            Updated after a Terrax Media review — the entries below show every change.
          </AppText>
        ) : null}
      </Panel>

      {holds.map((hold) => (
        <Panel key={hold.id} testID={`driver-fraud-hold-${hold.id}`}>
          <View style={styles.holdHead}>
            <View style={styles.flex}>
              <AppText variant="muted">Trip check</AppText>
              <AppText variant="h2" style={[text.lg, styles.gap1]}>
                {hold.title}
              </AppText>
            </View>
            <StatusChip tone={hold.status.tone} label={hold.status.label} />
          </View>
          <AppText variant="muted" style={styles.gap2}>
            {hold.body}
          </AppText>

          {hold.notices.length > 0 ? (
            <View style={styles.section}>
              <AppText style={[styles.disputeTitle, styles.updates]}>Updates</AppText>
              <View role="list" style={styles.notices}>
                {hold.notices.map((notice) => (
                  <View key={notice.id} role="listitem">
                    <AppText variant="small">{notice.text}</AppText>
                    <AppText style={[styles.micro, styles.gapHalf]}>{notice.date}</AppText>
                  </View>
                ))}
              </View>
            </View>
          ) : null}

          {hold.dispute ? (
            <View style={styles.section}>
              <View style={styles.disputeHead}>
                <AppText style={styles.disputeTitle}>What you told Terrax Media</AppText>
                <StatusChip tone={hold.dispute.status.tone} label={hold.dispute.status.label} />
              </View>
              <AppText variant="small" style={styles.gap2}>
                {hold.dispute.message}
              </AppText>
              {hold.dispute.reply ? (
                <View style={styles.reply}>
                  <AppText variant="muted" style={styles.replyTitle}>
                    Terrax Media replied
                  </AppText>
                  <AppText variant="small" style={styles.gap1}>
                    {hold.dispute.reply}
                  </AppText>
                </View>
              ) : null}
            </View>
          ) : hold.canDispute ? (
            <DisputeForm flagId={hold.id} tripId={tripId} onSubmitted={reload} />
          ) : (
            <AppText style={[styles.micro, styles.cleared]}>This review is closed and no dispute is needed.</AppText>
          )}
        </Panel>
      ))}

      <Panel>
        <AppText variant="h2" style={[text.lg, styles.panelTitle]}>
          Time counted
        </AppText>
        {trip.days.length > 0 ? (
          <>
          <View role="list">
            {trip.days.map((day, index) => (
              <View key={day.key} role="listitem" style={[styles.timeRow, index > 0 ? styles.divider : null]}>
                <View style={styles.flex}>
                  <AppText style={styles.label}>{day.date}</AppText>
                  <AppText style={[styles.micro, styles.gapHalf]}>{day.time}</AppText>
                </View>
                <AppText style={styles.figure}>{day.amount}</AppText>
              </View>
            ))}
          </View>
          <AppText variant="muted" style={styles.gapHalf}>
            {FULL_WEEK_NOTE}
          </AppText>
          </>
        ) : (
          <AppText variant="muted">No time counted on this trip.</AppText>
        )}
        {trip.excluded.length > 0 ? (
          <View style={styles.section}>
            <AppText variant="muted" style={styles.excludedTitle}>
              Time that didn&apos;t count
            </AppText>
            <View role="list" style={styles.excluded}>
              {trip.excluded.map((row) => (
                <View key={row.label} role="listitem" style={styles.row}>
                  <AppText variant="muted">{row.label}</AppText>
                  <AppText style={styles.figure}>{row.duration}</AppText>
                </View>
              ))}
            </View>
          </View>
        ) : null}
      </Panel>

      {trip.entries.length > 0 ? (
        <Panel style={styles.ledger}>
          <View style={styles.ledgerHead}>
            <AppText variant="h2" style={text.lg}>
              Pay for this trip
            </AppText>
            <AppText variant="muted" style={styles.gap1}>
              {PAY_DAY}
            </AppText>
          </View>
          <View role="list">
            {trip.entries.map((e, index) => (
              <View key={e.id} role="listitem" style={[styles.entry, index > 0 ? styles.divider : null]}>
                <View style={styles.flex}>
                  <AppText variant="small" numberOfLines={1}>
                    {e.label}
                  </AppText>
                  <AppText style={[styles.micro, styles.gapHalf]}>{e.date}</AppText>
                </View>
                <View style={styles.entryRight}>
                  <AppText style={styles.figure}>{e.amount}</AppText>
                  {e.chip ? <StatusChip tone={e.chip.tone} label={e.chip.label} /> : null}
                </View>
              </View>
            ))}
          </View>
        </Panel>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  back: { alignSelf: "flex-start" },
  backText: { fontSize: 13, lineHeight: 18, fontFamily: fonts.sans, color: colors.faint },
  flex: { flex: 1, minWidth: 0 },
  center: { textAlign: "center" },
  gapHalf: { marginTop: 2 },
  gap1: { marginTop: 4 },
  gap2: { marginTop: 8 },
  gap3: { marginTop: 12 },
  gap6: { marginTop: 24 },
  notFound: { padding: 32 },
  micro: { fontSize: 13, lineHeight: 18, fontFamily: fonts.sans, color: colors.faint },
  amount: { marginTop: 4, fontSize: 30, lineHeight: 36, fontFamily: fonts.display, color: colors.green },
  line: { ...text.sm, marginTop: 8, fontFamily: fonts.sans, color: colors.muted },
  paid: { color: colors.green },
  note: { fontSize: 13, lineHeight: 18, fontFamily: fonts.sans, color: colors.amber },
  holdHead: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  section: { marginTop: 16, borderTopWidth: 1, borderTopColor: colors.edge, paddingTop: 12 },
  updates: { marginBottom: 8 },
  notices: { gap: 8 },
  disputeHead: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 },
  disputeTitle: { ...text.sm, fontFamily: fonts.sansSemibold, color: colors.ink },
  reply: { marginTop: 12, borderRadius: radius.lg, backgroundColor: colors.raised, padding: 12 },
  replyTitle: { fontFamily: fonts.sansMedium },
  cleared: { marginTop: 16, color: colors.green },
  panelTitle: { marginBottom: 12 },
  timeRow: { flexDirection: "row", gap: 16, paddingVertical: 10 },
  divider: { borderTopWidth: 1, borderTopColor: colors.edge },
  label: { ...text.sm, fontFamily: fonts.sansMedium, color: colors.ink },
  figure: { ...text.sm, ...figure, color: colors.ink },
  excludedTitle: { marginBottom: 4, fontFamily: fonts.sansMedium },
  excluded: { gap: 6 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  ledger: { padding: 0, overflow: "hidden" },
  ledgerHead: { borderBottomWidth: 1, borderBottomColor: colors.edge, paddingHorizontal: 20, paddingVertical: 14 },
  entry: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 20, paddingVertical: 14 },
  entryRight: {
    maxWidth: "66%",
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  },
});
