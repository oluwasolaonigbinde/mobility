import { useNavigation, type NavigationProp } from "@react-navigation/native";
import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { presentEarningsPage, recentDays, recentPayments } from "@web/lib/driver/earnings-views";
import { PAY_DAY } from "@web/lib/driver/weekly-pay";
import { Disclosure } from "../components/Disclosure";
import { Icon } from "../components/Icon";
import { MoneyLine } from "../components/MoneyLine";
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

const UNAVAILABLE = { title: "Your earnings couldn't be loaded", detail: "Try again shortly." };

type EarningsPage = ReturnType<typeof presentEarningsPage>;

/**
 * The website's driver Earnings page (`driver/(portal)/earnings/page.tsx`): the
 * week's hours with the server's totals, the payments with their trips, then each work
 * day with its hours, its money by state and its trips. Every figure and status comes
 * from the website's own loader and `presentEarningsPage`.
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
    body = <Notice title="You're offline" detail="Reconnect to see your earnings." onRetry={reload} />;
  else if (result.data.state !== "ready") body = <Notice {...UNAVAILABLE} onRetry={reload} />;
  else body = <EarningsContent page={presentEarningsPage(result.data.data)} />;

  return (
    <Screen onRefresh={active ? reload : undefined} refreshing={reloading}>
      <AppText variant="h1">Earnings</AppText>
      {body}
    </Screen>
  );
}

function EarningsContent({ page }: { page: EarningsPage }) {
  // The website keeps these in the address; here they last while the screen is open.
  const [allPayments, setAllPayments] = useState(false);
  const [allDays, setAllDays] = useState(false);
  const openLink = useDriverLink();
  if (page.days.length === 0)
    return (
      <Panel>
        <AppText variant="small">No earnings yet.</AppText>
        <AppText variant="muted" style={styles.gap1}>
          {PAY_DAY}
        </AppText>
      </Panel>
    );
  const payments = allPayments ? page.payments : recentPayments(page.payments);
  const days = allDays ? page.days : recentDays(page.days);
  return (
    <>
      <Panel>
        <AppText style={styles.weekHours}>{page.weekHours}</AppText>
        <AppText variant="muted" style={styles.gap1}>
          Time in the campaign area, checked trips only.
        </AppText>
        {page.totals.map((total) => (
          <View key={total.currency} style={[styles.part, styles.totals]}>
            {total.rows.map((row) => (
              <View key={row.label} style={styles.ends}>
                <AppText variant="muted">{row.label}</AppText>
                <AppText style={styles.total}>{row.amount}</AppText>
              </View>
            ))}
          </View>
        ))}
        {page.owed.map((line) => (
          <View key={line} style={styles.part}>
            <AppText variant="small">{line}</AppText>
          </View>
        ))}
      </Panel>
      <Panel style={styles.list}>
        <View style={styles.listHead}>
          <AppText variant="h2" style={text.lg}>
            Payments
          </AppText>
          {page.bankNeeded ? (
            <>
              <AppText variant="small" style={[styles.gap2, styles.warning]}>
                {page.bankNeeded.text}
              </AppText>
              <TextLink
                title={page.bankNeeded.link.label}
                onPress={() => openLink(page.bankNeeded!.link.href)}
                style={styles.link}
              />
            </>
          ) : null}
          <AppText variant="muted" style={styles.gap1}>
            {PAY_DAY}
          </AppText>
          {page.payNotes.map((note) => (
            <AppText key={note} variant="muted" style={styles.gap1}>
              {note}
            </AppText>
          ))}
          {payments.length ? null : (
            <AppText variant="small" style={styles.gap3}>
              No payments yet.
            </AppText>
          )}
        </View>
        <View role="list">
          {payments.map((payment) => (
            <Payment key={payment.id} payment={payment} />
          ))}
        </View>
        {payments.length < page.payments.length ? (
          <ShowAll title="Show all payments" onPress={() => setAllPayments(true)} />
        ) : null}
      </Panel>
      <Panel style={styles.list}>
        <View style={styles.listHead}>
          <AppText variant="h2" style={text.lg}>
            Work days
          </AppText>
        </View>
        <View role="list">
          {days.map((day) => (
            <WorkDay key={day.key} day={day} />
          ))}
        </View>
        {days.length < page.days.length ? <ShowAll title="Show all days" onPress={() => setAllDays(true)} /> : null}
      </Panel>
    </>
  );
}

const ShowAll = ({ title, onPress }: { title: string; onPress: () => void }) => (
  <TextLink title={title} role="button" onPress={onPress} style={[styles.showAll, styles.divider]} />
);

const useOpenTrip = () => {
  const navigation = useNavigation<NavigationProp<EarningsStackParamList>>();
  return (tripId: string) => navigation.navigate("TripEarnings", { tripId });
};

/** A row that opens a trip: anywhere on it, as on the website. */
function TripRow({ tripId, inset, children }: { tripId: string; inset?: boolean; children: ReactNode }) {
  const openTrip = useOpenTrip();
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => openTrip(tripId)}
      style={({ pressed }) => [styles.tripRow, inset ? styles.inset : null, pressed ? styles.pressed : null]}
    >
      <View style={styles.flex}>{children}</View>
      <Icon name="right" color={colors.muted} />
    </Pressable>
  );
}

function Payment({ payment }: { payment: EarningsPage["payments"][number] }) {
  const openLink = useDriverLink();
  const { link } = payment;
  return (
    <View role="listitem" style={styles.divider}>
      <Disclosure
        style={styles.row}
        summary={
          <View style={[styles.ends, styles.summary]}>
            <View style={styles.flex}>
              <AppText style={[styles.strong, payment.paid ? styles.paid : null]}>{payment.status}</AppText>
              <AppText variant="muted">{payment.trips}</AppText>
            </View>
            <AppText style={styles.amount}>{payment.amount}</AppText>
          </View>
        }
      >
        <View style={styles.opened}>
          {payment.weeks.map((week) => (
            <View key={week.key}>
              {payment.weeks.length > 1 ? (
                <View style={[styles.ends, styles.week]}>
                  <AppText accessibilityRole="header" variant="small" style={styles.weekTitle}>
                    {week.title}
                  </AppText>
                  <AppText style={styles.smallAmount}>{week.amount}</AppText>
                </View>
              ) : null}
              {week.trips.map((trip) => (
                <TripRow key={trip.key} tripId={trip.tripId}>
                  <View style={styles.ends}>
                    <View style={styles.flex}>
                      <AppText variant="label">{trip.date}</AppText>
                      <AppText variant="muted">{trip.detail}</AppText>
                      {trip.wentToDebt ? <AppText variant="muted">{trip.wentToDebt}</AppText> : null}
                    </View>
                    <AppText style={styles.smallAmount}>{trip.amount}</AppText>
                  </View>
                </TripRow>
              ))}
            </View>
          ))}
        </View>
      </Disclosure>
      {link ? <TextLink title={link.label} onPress={() => openLink(link.href)} style={styles.problem} /> : null}
    </View>
  );
}

function WorkDay({ day }: { day: EarningsPage["days"][number] }) {
  const openLink = useDriverLink();
  const openTrip = useOpenTrip();
  const [trip, ...more] = day.trips;
  const { link } = day;
  const words = (
    <View style={styles.summary}>
      <View style={styles.ends}>
        <AppText style={styles.strong}>{day.date}</AppText>
        <AppText style={styles.amount}>{day.amount}</AppText>
      </View>
      {day.oneLine ? (
        <View style={[styles.ends, styles.gap1]}>
          {day.hours ? <AppText variant="small">{day.hours}</AppText> : null}
          <MoneyLine line={day.lines[0]!} />
        </View>
      ) : (
        <>
          {day.hours ? (
            <AppText variant="small" style={styles.gap1}>
              {day.hours}
            </AppText>
          ) : null}
          {day.lines.map((line) => (
            <MoneyLine key={`${line.text} ${line.amount}`} line={line} style={styles.gap1} />
          ))}
        </>
      )}
      {day.tripsHint ? <AppText style={styles.hint}>{day.tripsHint}</AppText> : null}
    </View>
  );
  return (
    <View role="listitem" style={styles.divider}>
      {more.length ? (
        <Disclosure summary={words} style={styles.row}>
          <View role="list">
            {day.trips.map(({ id, label }) => (
              <View key={id} role="listitem">
                <TripRow tripId={id}>
                  <AppText variant="small">{label}</AppText>
                </TripRow>
              </View>
            ))}
          </View>
        </Disclosure>
      ) : trip ? (
        <TripRow tripId={trip.id} inset>
          {words}
        </TripRow>
      ) : (
        <View style={[styles.tripRow, styles.inset]}>
          <View style={styles.flex}>{words}</View>
          <View style={styles.noArrow} />
        </View>
      )}
      {link ? (
        <TextLink
          title={link.label}
          onPress={() => (link.tripId ? openTrip(link.tripId) : openLink("/driver/help"))}
          style={styles.problem}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  weekHours: { fontFamily: fonts.sansSemibold },
  gap1: { marginTop: 4 },
  gap2: { marginTop: 8 },
  gap3: { marginTop: 12 },
  warning: { color: colors.coral },
  link: { alignSelf: "flex-start" },
  hint: { ...text.sm, marginTop: 8, fontFamily: fonts.sansMedium, color: colors.amber },
  opened: { paddingBottom: 12 },
  part: { marginTop: 16, paddingTop: 16, borderTopWidth: 1, borderTopColor: colors.edge },
  totals: { gap: 8 },
  ends: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  total: { ...text.base, ...figure, fontFamily: fonts.sansMedium, color: colors.ink },
  amount: { ...text.base, ...figure, color: colors.ink },
  smallAmount: { ...text.sm, ...figure, color: colors.ink },
  list: { padding: 0, overflow: "hidden" },
  listHead: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 16 },
  divider: { borderTopWidth: 1, borderTopColor: colors.edge },
  row: { paddingHorizontal: 20 },
  summary: { paddingVertical: 14 },
  strong: { ...text.base, fontFamily: fonts.sansMedium, color: colors.ink },
  paid: { color: colors.green },
  week: { paddingTop: 8 },
  weekTitle: { flexShrink: 1, fontFamily: fonts.sansSemibold },
  tripRow: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 4 },
  inset: { paddingHorizontal: 20, paddingVertical: 0 },
  noArrow: { width: 20 },
  pressed: { backgroundColor: colors.raised },
  problem: { alignSelf: "flex-start", marginLeft: 20, marginTop: -8 },
  showAll: { paddingHorizontal: 20 },
});
