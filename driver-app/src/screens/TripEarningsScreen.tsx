import { useNavigation, useRoute, type NavigationProp, type RouteProp } from "@react-navigation/native";
import { StyleSheet, View } from "react-native";
import { presentFraudHold, presentTripEarnings } from "@web/lib/driver/earnings-views";
import { FULL_WEEK_NOTE } from "@web/lib/driver/weekly-pay";
import { MoneyLine } from "../components/MoneyLine";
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

const UNAVAILABLE = { title: "This trip couldn't be loaded", detail: "Try again shortly." };

/**
 * The website's trip earnings page (`driver/(portal)/earnings/trips/[tripId]`): what
 * the trip earned and where that money stands, the time counted and not counted, each
 * trip check with its dispute, and the pay entries when there is more to say than the
 * amount. The reads and every figure, date and label are the website's own
 * (`loadTripEarnings`, `presentTripEarnings`, `presentFraudHold`). Pay is never shown
 * without the holds.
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
  if (!active) body = <Notice {...UNAVAILABLE} />;
  else if (result.state === "loading") body = <LoadingBlocks heights={[128, 176, 144]} />;
  else if (result.state === "error")
    body = <Notice title="You're offline" detail="Reconnect to see this trip's pay." onRetry={reload} />;
  else if (result.data.state === "missing")
    body = (
      <Panel style={styles.empty}>
        <AppText style={styles.center}>This trip isn&apos;t on your account.</AppText>
      </Panel>
    );
  else if (result.data.state !== "ready") body = <Notice {...UNAVAILABLE} onRetry={reload} />;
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
        accessibilityLabel="Earnings"
        onPress={() => navigation.navigate("EarningsList")}
        style={styles.back}
      />
      <AppText variant="h1">Trip earnings</AppText>
    </View>
  );
}

type Trip = ReturnType<typeof presentTripEarnings>;
type Hold = ReturnType<typeof presentFraudHold>;

const Fact = ({ label, value }: { label: string; value: string }) => (
  <View role="listitem" style={styles.ends}>
    <AppText variant="muted" style={styles.shrink}>
      {label}
    </AppText>
    <AppText style={styles.figure}>{value}</AppText>
  </View>
);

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
        {trip.date ? <AppText variant="muted">{trip.date}</AppText> : null}
        <AppText style={styles.amount}>{trip.amount}</AppText>
        {trip.lines.map((line) => (
          <MoneyLine key={`${line.text} ${line.amount}`} line={line} style={styles.gap2} />
        ))}
        {trip.deductionNote ? (
          <AppText variant="small" style={styles.gap2}>
            {trip.deductionNote}
          </AppText>
        ) : null}
        {trip.recomputed ? (
          <AppText variant="small" style={styles.gap2}>
            Terrax Media corrected this trip&apos;s pay. Every change is below.
          </AppText>
        ) : null}

        <View style={styles.section}>
          {trip.days.length > 1 ? (
            <View role="list" style={styles.days}>
              {trip.days.map((day) => (
                <View key={day.key} role="listitem">
                  <View style={styles.ends}>
                    <AppText variant="label">{day.date}</AppText>
                    <AppText style={styles.figure}>{day.amount}</AppText>
                  </View>
                  <View style={[styles.ends, styles.gap1]}>
                    <AppText variant="muted" style={styles.shrink}>
                      {`${day.time} in the campaign area`}
                    </AppText>
                    <AppText style={[styles.figure, styles.muted]}>{day.miles}</AppText>
                  </View>
                </View>
              ))}
            </View>
          ) : trip.time ? (
            <View role="list" style={styles.facts}>
              <Fact label="Time in the campaign area" value={trip.time} />
              {trip.miles ? <Fact label="Distance" value={trip.miles} /> : null}
            </View>
          ) : (
            <AppText variant="muted">No time counted on this trip.</AppText>
          )}
          {trip.time ? (
            <AppText variant="muted" style={styles.gap3}>
              {FULL_WEEK_NOTE}
            </AppText>
          ) : null}
        </View>

        {trip.excluded.length > 0 ? (
          <View style={styles.section}>
            <AppText accessibilityRole="header" style={styles.subheading}>
              Time that didn&apos;t count
            </AppText>
            <View role="list" style={[styles.facts, styles.gap2]}>
              {trip.excluded.map((row) => (
                <Fact key={row.label} label={row.label} value={row.duration} />
              ))}
            </View>
          </View>
        ) : null}
      </Panel>

      {holds.map((hold) => (
        <Panel key={hold.id} testID={`driver-fraud-hold-${hold.id}`}>
          <View style={styles.holdHead}>
            <AppText variant="h2" style={text.lg}>
              Trip check
            </AppText>
            <StatusChip tone={hold.status.tone} label={hold.status.label} />
          </View>
          <AppText variant="small" style={styles.gap2}>
            {hold.body}
          </AppText>

          {hold.dispute ? (
            <View style={styles.section}>
              <View style={styles.holdHead}>
                <AppText accessibilityRole="header" style={styles.subheading}>
                  What you told Terrax Media
                </AppText>
                <StatusChip tone={hold.dispute.status.tone} label={hold.dispute.status.label} />
              </View>
              <AppText variant="small" style={styles.gap2}>
                {hold.dispute.message}
              </AppText>
              {hold.dispute.reply ? (
                <View style={styles.reply}>
                  <View style={styles.ends}>
                    <AppText variant="label" style={styles.shrink}>
                      Terrax Media replied
                    </AppText>
                    {hold.dispute.repliedOn ? <AppText variant="muted">{hold.dispute.repliedOn}</AppText> : null}
                  </View>
                  <AppText variant="small" style={styles.gap1}>
                    {hold.dispute.reply}
                  </AppText>
                </View>
              ) : null}
            </View>
          ) : hold.canDispute ? (
            <DisputeForm flagId={hold.id} tripId={tripId} onSubmitted={reload} />
          ) : null}

          {hold.update ? (
            <View style={[styles.section, styles.ends]}>
              <AppText variant="muted" style={styles.shrink}>
                {hold.update.text}
              </AppText>
              <AppText variant="muted" style={styles.fixed}>
                {hold.update.date}
              </AppText>
            </View>
          ) : null}
        </Panel>
      ))}

      {trip.entries.length > 0 ? (
        <Panel style={styles.ledger}>
          <AppText variant="h2" style={[text.lg, styles.ledgerHead]}>
            Pay for this trip
          </AppText>
          <View role="list">
            {trip.entries.map((e) => (
              <View key={e.id} role="listitem" style={styles.entry}>
                <View style={styles.shrink}>
                  <AppText variant="label">{e.label}</AppText>
                  <AppText variant="muted">{e.date}</AppText>
                </View>
                <View style={styles.entryRight}>
                  {e.chip ? <StatusChip tone={e.chip.tone} label={e.chip.label} /> : null}
                  <AppText style={styles.figure}>{e.amount}</AppText>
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
  empty: { padding: 24, alignItems: "center" },
  center: { textAlign: "center" },
  shrink: { flexShrink: 1 },
  fixed: { flexShrink: 0 },
  gap1: { marginTop: 4 },
  gap2: { marginTop: 8 },
  gap3: { marginTop: 12 },
  amount: { ...text["3xl"], marginTop: 4, fontFamily: fonts.display, color: colors.ink },
  muted: { color: colors.muted },
  figure: { ...text.sm, ...figure, color: colors.ink },
  ends: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  section: { marginTop: 16, borderTopWidth: 1, borderTopColor: colors.edge, paddingTop: 16 },
  days: { gap: 12 },
  facts: { gap: 8 },
  subheading: { ...text.sm, fontFamily: fonts.sansSemibold, color: colors.ink },
  holdHead: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12 },
  reply: { marginTop: 12, borderRadius: radius.lg, backgroundColor: colors.raised, padding: 12 },
  ledger: { padding: 0, overflow: "hidden" },
  ledgerHead: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 16 },
  entry: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    borderTopWidth: 1,
    borderTopColor: colors.edge,
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  entryRight: {
    maxWidth: "66%",
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  },
});
