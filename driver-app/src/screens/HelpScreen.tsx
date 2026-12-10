import { useNavigation, type NavigationProp } from "@react-navigation/native";
import { useRef } from "react";
import { Pressable, StyleSheet, View, type ScrollViewInstance } from "react-native";
import type { components } from "@web/lib/api/schema";
import { CATEGORY_LABELS, COMPLAINANT_STATUS, formatWat, referenceText } from "@web/lib/complaints/labels";
import { Button } from "../components/Button";
import { Disclosure } from "../components/Disclosure";
import { Panel } from "../components/Panel";
import { LoadingBlocks } from "../components/Skeleton";
import { StatusChip } from "../components/StatusChip";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { loadHelp, type HelpData } from "../help/help-data";
import type { HelpStackParamList } from "../navigation/types";
import { useApiClients, useSession } from "../runtime/hooks";
import { colors, fonts, text } from "../theme/tokens";
import { APP_COPY } from "./app-copy";
import { RaiseComplaintForm } from "./help/ComplaintForms";
import { Screen } from "./Screen";
import { useLoad, useReloadOnFocus } from "./use-load";

type Summary = components["schemas"]["ComplaintSummaryRead"];

/** The website's "Cardvert couldn't load this right now. Try again" panel. */
export function HelpUnavailable({ title, onRetry }: { title: string; onRetry?: () => void }) {
  return (
    <Panel role="alert" style={styles.unavailable}>
      <AppText variant="label" style={styles.unavailableTitle}>
        {title}
      </AppText>
      <View style={styles.unavailableLine}>
        <AppText variant="muted">Cardvert couldn&apos;t load this right now. </AppText>
        {onRetry ? <TextLink title="Try again" onPress={onRetry} /> : null}
      </View>
    </Panel>
  );
}

/**
 * The website's driver Help page (`driver/(portal)/help/page.tsx` and
 * `ComplaintHelpPage`): the job's pay line, Phone setup, the driver's messages and
 * requests (which ones Terrax Media replied to), and the form to raise one. A row
 * opens its conversation inside Help; a raised request opens its new conversation.
 */
export function HelpScreen() {
  const { api } = useApiClients();
  const session = useSession();
  const active = session.status === "active";
  const { result, reloading, reload } = useLoad(() => loadHelp(api), { enabled: active });
  useReloadOnFocus(reload);
  const navigation = useNavigation<NavigationProp<HelpStackParamList>>();
  const scroll = useRef<ScrollViewInstance>(null);
  const formY = useRef(0);

  const open = (complaintId: string) => navigation.navigate("Conversation", { complaintId });

  let body;
  if (!active) body = <HelpUnavailable title="Your messages couldn't be loaded" />;
  else if (result.state !== "ready") body = <LoadingBlocks />;
  else body = <HelpContent data={result.data} onOpen={open} onRetry={reload} formY={formY} />;

  const missing = result.state === "ready" && result.data.list.state === "missing";
  return (
    <Screen scrollRef={scroll} onRefresh={active ? reload : undefined} refreshing={reloading}>
      {result.state === "ready" && result.data.conflictMessage ? (
        <AppText role="alert">{result.data.conflictMessage}</AppText>
      ) : null}
      <View style={styles.heading}>
        <AppText variant="h1">Help</AppText>
        {active && result.state === "ready" && !missing ? (
          <Button title="Send a message" onPress={() => scroll.current?.scrollTo({ y: formY.current, animated: true })} />
        ) : null}
      </View>
      {body}
    </Screen>
  );
}

function HelpContent({
  data,
  onOpen,
  onRetry,
  formY,
}: {
  data: HelpData;
  onOpen: (complaintId: string) => void;
  onRetry: () => void;
  formY: { current: number };
}) {
  const navigation = useNavigation();
  const { list, options } = data;
  const waiting = list.state === "ready" ? list.data.items.filter((item) => item.waiting_on_you) : [];
  return (
    <>
      <Panel>
        <AppText variant="small" style={styles.payText}>
          {data.payText}
        </AppText>
      </Panel>
      <Disclosure summary="Phone setup" style={styles.details}>
        <AppText variant="muted" style={styles.detailsText}>
          {APP_COPY.phonePrompt}
        </AppText>
        <TextLink title="Check this phone" onPress={() => navigation.navigate("PhoneCheck")} />
      </Disclosure>
      <Panel style={styles.listPanel}>
        <View style={styles.listHeader}>
          <AppText variant="h3" style={styles.display}>
            My messages and requests
          </AppText>
          {waiting.length > 0 ? (
            <AppText style={styles.waiting}>
              Terrax Media replied to {waiting.length === 1 ? "one" : waiting.length} of your messages.
            </AppText>
          ) : null}
        </View>
        {list.state === "ready" ? (
          list.data.items.length === 0 ? (
            <AppText variant="muted" style={styles.empty}>
              You haven&apos;t sent any messages.
            </AppText>
          ) : (
            <View role="list">
              {list.data.items.map((item, index) => (
                <ComplaintRow key={item.id} item={item} first={index === 0} onOpen={onOpen} />
              ))}
            </View>
          )
        ) : list.state === "missing" ? (
          <AppText variant="muted" style={styles.missing}>
            Help opens once your driver profile is set up.
          </AppText>
        ) : (
          <View style={styles.unavailableWrap}>
            <HelpUnavailable title="Your messages couldn't be loaded" onRetry={onRetry} />
          </View>
        )}
      </Panel>
      {list.state !== "missing" ? (
        <Panel onLayout={(event) => (formY.current = event.nativeEvent.layout.y)}>
          <AppText variant="h3" style={[styles.display, styles.formTitle]}>
            Get help
          </AppText>
          <RaiseComplaintForm references={options.state === "ready" ? options.data : null} onRaised={onOpen} />
        </Panel>
      ) : null}
    </>
  );
}

function ComplaintRow({ item, first, onOpen }: { item: Summary; first: boolean; onOpen: (id: string) => void }) {
  const status = COMPLAINANT_STATUS[item.status];
  return (
    <View role="listitem">
      <Pressable
        accessibilityRole="link"
        onPress={() => onOpen(item.id)}
        style={({ pressed }) => [styles.row, first ? null : styles.divider, pressed ? styles.pressed : null]}
      >
        <View style={styles.rowText}>
          <AppText variant="label">{CATEGORY_LABELS[item.category]}</AppText>
          <AppText style={styles.rowMeta}>
            {referenceText(item.reference_type, item.reference_label)} · Last message {formatWat(item.last_message_at)}
          </AppText>
        </View>
        <StatusChip tone={status.tone} label={status.label} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 12 },
  payText: { lineHeight: 24 },
  details: { borderWidth: 1, borderColor: colors.edge, borderRadius: 8, padding: 16 },
  detailsText: { marginTop: 8 },
  listPanel: { padding: 0, overflow: "hidden" },
  listHeader: { paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.edge },
  display: { fontFamily: fonts.display },
  waiting: { ...text.xs, marginTop: 4, fontFamily: fonts.sans, color: colors.amber },
  empty: { paddingHorizontal: 20, paddingVertical: 32, textAlign: "center" },
  missing: { paddingHorizontal: 20, paddingVertical: 24 },
  unavailableWrap: { padding: 16 },
  unavailable: { padding: 20 },
  unavailableTitle: { ...text.base, fontFamily: fonts.sansSemibold },
  unavailableLine: { marginTop: 4, flexDirection: "row", flexWrap: "wrap", alignItems: "center" },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  divider: { borderTopWidth: 1, borderTopColor: "rgba(224, 232, 221, 0.6)" },
  pressed: { backgroundColor: "rgba(245, 248, 244, 0.6)" },
  rowText: { flexShrink: 1, gap: 2 },
  rowMeta: { ...text.xs, fontFamily: fonts.sans, color: colors.muted },
  formTitle: { marginBottom: 16 },
});
