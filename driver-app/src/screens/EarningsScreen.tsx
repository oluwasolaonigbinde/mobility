import { useNavigation, type NavigationProp } from "@react-navigation/native";
import { StyleSheet, View } from "react-native";
import { presentEarningsPage } from "@web/lib/driver/earnings-views";
import { Disclosure } from "../components/Disclosure";
import { Icon } from "../components/Icon";
import { Notice } from "../components/Notice";
import { Panel } from "../components/Panel";
import { LoadingBlocks } from "../components/Skeleton";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { loadEarnings } from "../earnings/earnings-data";
import { useDriverLink } from "../navigation/driver-links";
import type { EarningsStackParamList } from "../navigation/types";
import { useApiClients, useSession } from "../runtime/hooks";
import { colors, fonts, text } from "../theme/tokens";
import { Screen } from "./Screen";
import { useFreshWhileOnline, useLoad, useReloadOnFocus } from "./use-load";

const UNAVAILABLE = {
  title: "Earnings unavailable",
  detail: "Your complete daily history could not be verified.",
};

/**
 * The website's driver Earnings page (`driver/(portal)/earnings/page.tsx`): the
 * week's hours, the server's this-week, total and on-hold figures, then each day with
 * its hours, its status, a Help link on a held day, and its trips. Every figure and status comes from the
 * website's own loader and `presentEarningsPage`.
 */
export function EarningsScreen() {
  const { api } = useApiClients();
  const session = useSession();
  const active = session.status === "active";
  const { result: loaded, reloading, reload } = useLoad(() => loadEarnings(api), { enabled: active });
  const result = useFreshWhileOnline(loaded, reload);
  useReloadOnFocus(reload);

  let body;
  if (!active) body = <Notice {...UNAVAILABLE} />;
  else if (result.state === "loading") body = <LoadingBlocks />;
  else if (result.state === "error")
    body = (
      <Notice
        title="Reconnect to check earnings"
        detail="Current amounts are hidden while offline."
        onRetry={reload}
      />
    );
  else if (result.data.state !== "ready") body = <Notice {...UNAVAILABLE} onRetry={reload} />;
  else body = <EarningsContent page={presentEarningsPage(result.data.data)} />;

  return (
    <Screen onRefresh={active ? reload : undefined} refreshing={reloading}>
      <View style={styles.heading}>
        <Icon name="wallet" size={24} />
        <AppText variant="h1">Earnings</AppText>
      </View>
      {body}
    </Screen>
  );
}

function EarningsContent({ page }: { page: ReturnType<typeof presentEarningsPage> }) {
  const navigation = useNavigation<NavigationProp<EarningsStackParamList>>();
  const openLink = useDriverLink();
  if (page.days.length === 0)
    return (
      <Panel style={styles.empty}>
        <AppText variant="small">No earnings yet.</AppText>
      </Panel>
    );
  return (
    <>
      <Panel>
        <AppText style={styles.weekHours}>{page.weekHours}</AppText>
        <AppText variant="muted" style={styles.hoursNote}>
          Time in the campaign area, from trips already checked.
        </AppText>
      </Panel>
      {page.totals.map((total) => (
        <Panel key={total.currency} style={styles.totals}>
          {[
            ["This week", total.thisWeek],
            ["Total", total.total],
            ["On hold", total.onHold],
          ].map(([label, value]) => (
            <View key={label} style={styles.total}>
              <AppText variant="muted">{label}</AppText>
              <AppText style={styles.mono}>{value}</AppText>
            </View>
          ))}
        </Panel>
      ))}
      <Panel style={styles.list}>
        <View role="list">
          {page.days.map((day, index) => (
            <View key={day.key} role="listitem" style={[styles.day, index > 0 ? styles.divider : null]}>
              <View style={styles.row}>
                <AppText style={styles.date}>{day.date}</AppText>
                <AppText style={styles.mono}>{day.amount}</AppText>
              </View>
              {day.hours ? (
                <AppText variant="small" style={styles.statusRow}>
                  {day.hours}
                </AppText>
              ) : null}
              <View style={[styles.row, styles.statusRow]}>
                <AppText style={[styles.status, day.paid ? styles.paid : null]}>{day.status}</AppText>
                {day.onHold ? <TextLink title="Help" onPress={() => openLink("/driver/help")} /> : null}
              </View>
              {day.trips.length ? (
                <Disclosure summary="Trips" style={styles.trips}>
                  <View role="list" style={styles.tripList}>
                    {day.trips.map((trip) => (
                      <View key={trip.id} role="listitem">
                        <TextLink
                          title={trip.label}
                          onPress={() => navigation.navigate("TripEarnings", { tripId: trip.id })}
                          textStyle={styles.tripLink}
                        />
                      </View>
                    ))}
                  </View>
                </Disclosure>
              ) : null}
            </View>
          ))}
        </View>
      </Panel>
    </>
  );
}

const styles = StyleSheet.create({
  heading: { flexDirection: "row", alignItems: "center", gap: 12 },
  empty: { padding: 20 },
  weekHours: { fontFamily: fonts.sansSemibold, color: colors.ink },
  hoursNote: { marginTop: 4 },
  totals: { padding: 20, flexDirection: "row", gap: 12 },
  total: { flex: 1, gap: 2 },
  mono: { ...text.base, fontFamily: "monospace", color: colors.ink },
  list: { padding: 0, overflow: "hidden" },
  day: { paddingHorizontal: 20, paddingVertical: 16 },
  divider: { borderTopWidth: 1, borderTopColor: colors.edge },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  statusRow: { marginTop: 4 },
  date: { ...text.base, fontFamily: fonts.sansMedium, color: colors.ink },
  status: { ...text.sm, flexShrink: 1, fontFamily: fonts.sans, color: colors.muted },
  paid: { color: colors.green },
  trips: { marginTop: 8 },
  tripList: { gap: 8 },
  tripLink: { ...text.sm, fontFamily: fonts.sans },
});
