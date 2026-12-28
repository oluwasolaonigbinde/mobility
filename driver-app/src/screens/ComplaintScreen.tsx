import { useNavigation, useRoute, type NavigationProp, type RouteProp } from "@react-navigation/native";
import { StyleSheet, View } from "react-native";
import { CATEGORY_LABELS, COMPLAINANT_STATUS, SENDER_LABELS } from "@web/lib/complaints/labels";
import { formatDateTime } from "@web/lib/format";
import { Panel } from "../components/Panel";
import { LoadingBlocks } from "../components/Skeleton";
import { StatusChip } from "../components/StatusChip";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import { loadConversation } from "../help/help-data";
import type { HelpStackParamList } from "../navigation/types";
import { useApiClients, useSession } from "../runtime/hooks";
import { colors, fonts, text } from "../theme/tokens";
import { ComplaintMessageForm } from "./help/ComplaintForms";
import { HelpUnavailable } from "./HelpScreen";
import { Screen } from "./Screen";
import { useLoad, useReloadOnFocus } from "./use-load";

/**
 * The website's support conversation (`driver/(portal)/help/[complaintId]` and
 * `ComplaintConversationPage`): who said what and when, the resolved note, and the
 * reply form. After a reply the conversation is read again, as the website's
 * `revalidatePath` does, with the form and its confirmation kept on screen.
 */
export function ComplaintScreen() {
  const { complaintId } = useRoute<RouteProp<HelpStackParamList, "Conversation">>().params;
  const navigation = useNavigation<NavigationProp<HelpStackParamList>>();
  const { api } = useApiClients();
  const active = useSession().status === "active";
  const { result, reloading, reload } = useLoad(() => loadConversation(api, complaintId), {
    enabled: active,
    key: complaintId,
  });
  useReloadOnFocus(reload);

  const back = (
    <TextLink
      title="← Help"
      accessibilityLabel="Help"
      onPress={() => navigation.navigate("HelpList")}
      style={styles.back}
    />
  );
  const unavailable = (onRetry?: () => void) => (
    <Panel>
      <HelpUnavailable what="This conversation" onRetry={onRetry} />
    </Panel>
  );
  let body;
  if (!active) body = unavailable();
  else if (result.state !== "ready") body = <LoadingBlocks />;
  else if (result.data.state === "missing")
    body = (
      <Panel style={styles.empty}>
        <AppText>This conversation isn&apos;t on your account.</AppText>
      </Panel>
    );
  else if (result.data.state !== "ready") body = unavailable(reload);
  else {
    const complaint = result.data.data;
    const status = COMPLAINANT_STATUS[complaint.status];
    body = (
      <>
        <View style={styles.heading}>
          <View style={styles.headingText}>
            <AppText variant="h1">{CATEGORY_LABELS[complaint.category]}</AppText>
            {complaint.reference_label ? (
              <AppText variant="muted" style={styles.meta}>
                {complaint.reference_label}
              </AppText>
            ) : null}
          </View>
          <StatusChip tone={status.tone} label={status.label} />
        </View>
        <View role="list" accessibilityLabel="Conversation" style={styles.messages}>
          {complaint.messages.map((message, index) => {
            const theirs = message.sender === "terrax_media";
            return (
              <View key={index} role="listitem" style={[styles.message, theirs ? null : styles.own]}>
                <View style={styles.sender}>
                  <AppText style={styles.senderText}>{SENDER_LABELS[message.sender]}</AppText>
                  <AppText style={styles.senderText}>{formatDateTime(message.sent_at)}</AppText>
                </View>
                <View style={[styles.bubble, theirs ? null : styles.ownBubble]}>
                  <AppText variant="small" style={styles.body}>
                    {message.body}
                  </AppText>
                </View>
              </View>
            );
          })}
        </View>
        <Panel>
          {complaint.status === "resolved" ? (
            <AppText variant="small" style={styles.resolved}>
              This is resolved. Reply if you still need help and it will reopen.
            </AppText>
          ) : null}
          <ComplaintMessageForm complaintId={complaint.id} onSent={reload} />
        </Panel>
      </>
    );
  }

  return (
    <Screen onRefresh={active ? reload : undefined} refreshing={reloading}>
      {back}
      {body}
    </Screen>
  );
}

const styles = StyleSheet.create({
  back: { alignSelf: "flex-start" },
  empty: { padding: 24, alignItems: "center" },
  heading: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  headingText: { flexShrink: 1 },
  meta: { marginTop: 4 },
  messages: { gap: 12 },
  message: { maxWidth: "85%", alignSelf: "flex-start", gap: 4 },
  own: { alignSelf: "flex-end" },
  sender: { flexDirection: "row", flexWrap: "wrap", columnGap: 12 },
  senderText: { ...text.xs, fontFamily: fonts.sansMedium, color: colors.muted },
  bubble: { borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12, backgroundColor: colors.raised },
  ownBubble: { backgroundColor: "rgba(37, 111, 26, 0.1)" },
  body: { lineHeight: 24 },
  resolved: { marginBottom: 12 },
});
