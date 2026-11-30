import { useNavigation, useRoute, type NavigationProp, type RouteProp } from "@react-navigation/native";
import { StyleSheet, View } from "react-native";
import {
  CATEGORY_LABELS,
  COMPLAINANT_STATUS,
  SENDER_LABELS,
  formatWat,
  referenceText,
} from "@web/lib/complaints/labels";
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
      title="← My messages and requests"
      onPress={() => navigation.navigate("HelpList")}
      style={styles.back}
    />
  );
  let body;
  if (!active) body = <HelpUnavailable title="This conversation couldn't be loaded" />;
  else if (result.state !== "ready") body = <LoadingBlocks />;
  else if (result.data.state === "missing")
    body = (
      <Panel style={styles.empty}>
        <AppText variant="h3">Conversation not found</AppText>
        <AppText variant="muted" style={styles.emptyBody}>
          This conversation doesn&apos;t exist or isn&apos;t part of your account.
        </AppText>
      </Panel>
    );
  else if (result.data.state !== "ready")
    body = <HelpUnavailable title="This conversation couldn't be loaded" onRetry={reload} />;
  else {
    const complaint = result.data.data;
    const status = COMPLAINANT_STATUS[complaint.status];
    body = (
      <>
        <View style={styles.heading}>
          <View style={styles.headingText}>
            <AppText variant="h1">{CATEGORY_LABELS[complaint.category]}</AppText>
            <AppText variant="muted" style={styles.meta}>
              {referenceText(complaint.reference_type, complaint.reference_label)} · Raised{" "}
              {formatWat(complaint.created_at)}
            </AppText>
          </View>
          <StatusChip tone={status.tone} label={status.label} />
        </View>
        <View role="list" accessibilityLabel="Conversation" style={styles.messages}>
          {complaint.messages.map((message, index) => (
            <View key={index} role="listitem">
              <Panel style={[styles.message, message.sender === "terrax_media" ? styles.staff : null]}>
                <AppText style={styles.sender}>
                  {SENDER_LABELS[message.sender]} · {formatWat(message.sent_at)}
                </AppText>
                <AppText variant="small" style={styles.body}>
                  {message.body}
                </AppText>
              </Panel>
            </View>
          ))}
        </View>
        <Panel>
          {complaint.status === "resolved" ? (
            <AppText variant="muted" style={styles.resolved}>
              Terrax Media marked this as resolved. If you still need help, reply below and it will reopen.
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
  emptyBody: { marginTop: 8, textAlign: "center" },
  heading: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  headingText: { flexShrink: 1 },
  meta: { marginTop: 4 },
  messages: { gap: 12 },
  message: { padding: 16 },
  staff: { borderColor: "rgba(37, 111, 26, 0.4)" },
  sender: { ...text.xs, fontFamily: fonts.sansMedium, color: colors.muted },
  body: { marginTop: 8, lineHeight: 24 },
  resolved: { marginBottom: 12 },
});
