import { useNavigation, type NavigationProp } from "@react-navigation/native";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { components } from "@web/lib/api/schema";
import { CATEGORY_LABELS, COMPLAINANT_STATUS } from "@web/lib/complaints/labels";
import { formatDate } from "@web/lib/format";
import { Button } from "../components/Button";
import { CurrentJobProblem } from "../components/CurrentJobProblem";
import { Icon } from "../components/Icon";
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

/** Messages shown before "Show more", as on the website. */
const SHOWN = 10;

/** The website's one line for something that couldn't be read, with "Try again" where that can help. */
export function HelpUnavailable({ what, onRetry }: { what: string; onRetry?: () => void }) {
  return (
    <View role="alert" style={styles.unavailable}>
      <AppText>{what} couldn&apos;t be loaded.</AppText>
      {onRetry ? <TextLink title="Try again" onPress={onRetry} /> : null}
    </View>
  );
}

/**
 * The website's driver Help page (`driver/(portal)/help/page.tsx` and
 * `ComplaintHelpPage`): the form to send a message, opened in place by its button or from
 * the start when nothing was sent yet, the driver's messages, how they are paid and the
 * way to Phone settings check. A row opens its conversation inside Help; a sent message opens its new one.
 */
export function HelpScreen() {
  const { api } = useApiClients();
  const session = useSession();
  const active = session.status === "active";
  const { result, reloading, reload } = useLoad(() => loadHelp(api), { enabled: active });
  useReloadOnFocus(reload);
  const navigation = useNavigation<NavigationProp<HelpStackParamList>>();
  const [pressed, setPressed] = useState(false);

  const open = (complaintId: string) => navigation.navigate("Conversation", { complaintId });

  let body;
  if (!active)
    body = (
      <Panel>
        <HelpUnavailable what="Your messages" />
      </Panel>
    );
  else if (result.state !== "ready") body = <LoadingBlocks />;
  else body = <HelpContent data={result.data} onOpen={open} onRetry={reload} />;

  const list = active && result.state === "ready" ? result.data.list : null;
  const canSend = list !== null && list.state !== "missing";
  const formOpen = canSend && (pressed || (list.state === "ready" && list.data.items.length === 0));
  return (
    <Screen onRefresh={active ? reload : undefined} refreshing={reloading}>
      <View style={styles.heading}>
        <AppText variant="h1">Help</AppText>
        {canSend && !formOpen ? <Button title="Send a message" onPress={() => setPressed(true)} /> : null}
      </View>
      {result.state === "ready" && result.data.conflictMessage ? (
        <CurrentJobProblem message={result.data.conflictMessage} onHelp />
      ) : null}
      {formOpen && result.state === "ready" ? (
        <Panel>
          <AppText variant="h2" style={[text.lg, styles.formTitle]}>
            Send a message
          </AppText>
          <RaiseComplaintForm
            references={result.data.options.state === "ready" ? result.data.options.data : null}
            onRaised={(complaintId) => {
              setPressed(false);
              open(complaintId);
            }}
          />
        </Panel>
      ) : null}
      {body}
    </Screen>
  );
}

function HelpContent({
  data,
  onOpen,
  onRetry,
}: {
  data: HelpData;
  onOpen: (complaintId: string) => void;
  onRetry: () => void;
}) {
  const navigation = useNavigation();
  const { list } = data;
  const [all, setAll] = useState(false);
  return (
    <>
      <Panel style={styles.listPanel}>
        <View style={styles.listHeader}>
          <AppText variant="h2" style={text.lg}>
            Your messages
          </AppText>
        </View>
        {list.state === "ready" ? (
          list.data.items.length === 0 ? (
            <AppText variant="muted" style={styles.empty}>
              You haven&apos;t sent any messages.
            </AppText>
          ) : (
            <>
              <View role="list">
                {(all ? list.data.items : list.data.items.slice(0, SHOWN)).map((item, index) => (
                  <ComplaintRow key={item.id} item={item} first={index === 0} onOpen={onOpen} />
                ))}
              </View>
              {!all && list.data.items.length > SHOWN ? (
                <View style={[styles.more, styles.divider]}>
                  <Button title="Show more" variant="ghost" onPress={() => setAll(true)} />
                </View>
              ) : null}
            </>
          )
        ) : list.state === "missing" ? (
          <AppText variant="muted" style={styles.missing}>
            Help opens once your driver profile is set up.
          </AppText>
        ) : (
          <View style={styles.unavailableWrap}>
            <HelpUnavailable what="Your messages" onRetry={onRetry} />
          </View>
        )}
      </Panel>
      <Panel>
        <AppText variant="h2" style={text.lg}>
          How you&apos;re paid
        </AppText>
        <AppText variant="small" style={styles.payText}>
          {data.payText}
        </AppText>
      </Panel>
      <Panel style={styles.listPanel}>
        <Pressable
          accessibilityRole="link"
          onPress={() => navigation.navigate("PhoneCheck")}
          style={({ pressed }) => [styles.phoneRow, pressed ? styles.pressed : null]}
        >
          <View style={styles.phoneText}>
            <AppText style={styles.phoneTitle}>Phone settings check</AppText>
            <AppText variant="muted">{APP_COPY.phonePrompt}</AppText>
          </View>
          <Icon name="right" color={colors.muted} />
        </Pressable>
      </Panel>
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
          {item.reference_label ? <AppText variant="muted">{item.reference_label}</AppText> : null}
          <AppText variant="muted">{formatDate(item.last_message_at)}</AppText>
        </View>
        <StatusChip tone={status.tone} label={status.label} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 12 },
  payText: { marginTop: 8, lineHeight: 24 },
  phoneRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20, paddingVertical: 14 },
  phoneText: { flex: 1, gap: 2 },
  phoneTitle: { ...text.base, fontFamily: fonts.sansMedium, color: colors.ink },
  listPanel: { padding: 0, overflow: "hidden" },
  listHeader: { paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.edge },
  empty: { padding: 20 },
  missing: { paddingHorizontal: 20, paddingVertical: 24 },
  unavailable: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 },
  unavailableWrap: { paddingHorizontal: 20, paddingVertical: 14 },
  more: { paddingHorizontal: 20, paddingVertical: 14, alignItems: "flex-start" },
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
  formTitle: { marginBottom: 16 },
});
