import { useNavigation, type NavigationProp } from "@react-navigation/native";
import { StyleSheet, View } from "react-native";
import { presentEarningsPage } from "@web/lib/driver/earnings-views";
import { PAY_DAY } from "@web/lib/driver/weekly-pay";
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
import { colors, figure, fonts, text } from "../theme/tokens";
import { Screen } from "./Screen";
import { useFreshWhileOnline, useLoad, useReloadOnFocus } from "./use-load";

const UNAVAILABLE = {
  title: "Earnings unavailable",
  detail: "Your complete daily history could not be verified.",
};

/**
 * The website's driver Earnings page (`driver/(portal)/earnings/page.tsx`): the
 * week's hours, the server's this-week, total and on-hold figures, the payments with
 * their trips, then each day with its hours, its money by state, a Help link on held
 * money, and its trips. Every figure and status comes from the website's own loader and
 * `presentEarningsPage`.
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
      <Notice title="You're offline" detail="Reconnect to see your earnings." onRetry={reload} />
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
        <AppText variant="muted" style={styles.gap}>
          {PAY_DAY}
        </AppText>
      </Panel>
    );
  return (
    <>
      <Panel>
        <AppText style={styles.weekHours}>{page.weekHours}</AppText>
        <AppText variant="muted" style={styles.gap}>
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
              <AppText numberOfLines={1} adjustsFontSizeToFit style={styles.figure}>
                {value}
              </AppText>
            </View>
          ))}
        </Panel>
      ))}
      {page.owed.map((line) => (
        <Panel key={line}>
          <AppText>{line}</AppText>
        </Panel>
      ))}
      <Panel style={styles.list}>
        <View style={styles.listHead}>
          <AppText variant="h2" style={text.lg}>
            Payments
          </AppText>
          <AppText variant="muted" style={styles.gap}>
            {PAY_DAY}
          </AppText>
          {page.payNotes.map((note) => (
            <AppText key={note} variant="muted" style={styles.gap}>
              {note}
            </AppText>
          ))}
          {page.payments.length ? null : (
            <AppText variant="small" style={styles.noPayments}>
              No payments yet.
            </AppText>
          )}
        </View>
        <View role="list">
          {page.payments.map((payment, index) => (
            <View key={payment.id} role="listitem" style={[styles.day, index > 0 ? styles.divider : null]}>
              <View style={styles.row}>
                <AppText style={[styles.date, payment.paid ? styles.paid : null]}>{payment.status}</AppText>
                <AppText style={styles.figure}>{payment.amount}</AppText>
              </View>
              <Disclosure summary={payment.trips} style={styles.trips}>
                <View style={styles.weeks}>
                  {payment.weeks.map((week) => (
                    <View key={week.key} style={styles.tripList}>
                      <View style={styles.row}>
                        <AppText variant="small" style={styles.weekTitle}>
                          {week.title}
                        </AppText>
                        <AppText style={styles.figure}>{week.amount}</AppText>
                      </View>
                      {week.trips.map((trip) => (
                        <View key={trip.key} style={styles.paymentTrip}>
                          <View style={styles.tripText}>
                            <TextLink
                              title={trip.date}
                              onPress={() => navigation.navigate("TripEarnings", { tripId: trip.tripId })}
                              textStyle={styles.tripLink}
                            />
                            <AppText variant="muted">{trip.detail}</AppText>
                            {trip.wentToDebt ? <AppText variant="muted">{trip.wentToDebt}</AppText> : null}
                          </View>
                          <AppText style={styles.figure}>{trip.amount}</AppText>
                        </View>
                      ))}
                    </View>
                  ))}
                </View>
              </Disclosure>
            </View>
          ))}
        </View>
      </Panel>
      <Panel style={styles.list}>
        <View style={styles.listHead}>
          <AppText variant="h2" style={text.lg}>
            Each day
          </AppText>
        </View>
        <View role="list">
          {page.days.map((day, index) => (
            <View key={day.key} role="listitem" style={[styles.day, index > 0 ? styles.divider : null]}>
              <View style={styles.row}>
                <AppText style={styles.date}>{day.date}</AppText>
                <AppText style={styles.figure}>{day.amount}</AppText>
              </View>
              {day.hours ? (
                <AppText variant="small" style={styles.statusRow}>
                  {day.hours}
                </AppText>
              ) : null}
              {day.lines.map((line) => (
                <View key={line.text} style={[styles.row, styles.statusRow]}>
                  <AppText style={[styles.status, line.tone === "paid" ? styles.paid : null]}>{line.text}</AppText>
                  {line.tone === "held" ? <TextLink title="Help" onPress={() => openLink("/driver/help")} /> : null}
                </View>
              ))}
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
  gap: { marginTop: 4 },
  totals: { padding: 20, flexDirection: "row", gap: 12 },
  total: { flex: 1, gap: 2 },
  figure: { ...text.base, ...figure, color: colors.ink },
  list: { padding: 0, overflow: "hidden" },
  listHead: { paddingHorizontal: 20, paddingTop: 20 },
  noPayments: { marginTop: 12, marginBottom: 20 },
  day: { paddingHorizontal: 20, paddingVertical: 16 },
  divider: { borderTopWidth: 1, borderTopColor: colors.edge },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  statusRow: { marginTop: 4 },
  date: { ...text.base, fontFamily: fonts.sansMedium, color: colors.ink },
  status: { ...text.sm, flexShrink: 1, fontFamily: fonts.sans, color: colors.muted },
  paid: { color: colors.green },
  trips: { marginTop: 8 },
  weeks: { gap: 12 },
  weekTitle: { flexShrink: 1, fontFamily: fonts.sansSemibold },
  tripList: { gap: 8 },
  paymentTrip: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
  tripText: { flex: 1, minWidth: 0 },
  tripLink: { ...text.sm, fontFamily: fonts.sans },
});
