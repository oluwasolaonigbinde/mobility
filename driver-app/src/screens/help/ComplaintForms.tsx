import { useRef, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import type { components } from "@web/lib/api/schema";
import { COMPLAINT_MESSAGE_MAX_LENGTH } from "@web/lib/complaints/complaint-rules";
import { CATEGORY_LABELS, PARTY_CATEGORIES } from "@web/lib/complaints/labels";
import { Button } from "../../components/Button";
import { ChoiceField } from "../../components/ChoiceField";
import { AppText } from "../../components/Text";
import { raiseComplaint, sendFollowUp, type ComplaintResult } from "../../help/help-data";
import { expoRandom } from "../../platform/expo";
import { useApiClients } from "../../runtime/hooks";
import { colors, fonts, radius, text } from "../../theme/tokens";

type ReferenceOptions = components["schemas"]["ComplaintReferenceOptions"];

/**
 * The website's complaint forms (`components/complaints/forms.tsx`, driver side): the
 * same fields, labels, placeholders and limits, and the server actions' rules and
 * wording through `help-data.ts`. One idempotency key per message: kept across
 * retries of the same send and renewed only after a success.
 */
function useIdempotentSend() {
  const requestId = useRef<string | null>(null);
  // A ref, so two taps in one frame send once.
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [state, setState] = useState<ComplaintResult>({});
  const send = async (call: (clientRequestId: string) => Promise<ComplaintResult>) => {
    if (sending.current) return null;
    sending.current = true;
    setPending(true);
    requestId.current ??= expoRandom.randomUUID();
    const next = await call(requestId.current);
    if (next.done || next.complaintId) requestId.current = null;
    setState(next);
    sending.current = false;
    setPending(false);
    return next;
  };
  return { pending, state, setState, send };
}

function Feedback({ state }: { state: ComplaintResult }) {
  return (
    <View accessibilityLiveRegion="polite">
      {state.error ? (
        <AppText role="alert" style={styles.error}>
          {state.error}
        </AppText>
      ) : null}
      {state.done && !state.error ? <AppText style={styles.done}>✓ {state.done}</AppText> : null}
    </View>
  );
}

function MessageField({
  label,
  placeholder,
  value,
  onChange,
  editable,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  editable: boolean;
}) {
  return (
    <View style={styles.field}>
      <AppText style={styles.label}>{label}</AppText>
      <TextInput
        accessibilityLabel={label}
        placeholder={placeholder}
        placeholderTextColor={colors.faint}
        multiline
        maxLength={COMPLAINT_MESSAGE_MAX_LENGTH}
        value={value}
        onChangeText={onChange}
        editable={editable}
        textAlignVertical="top"
        style={styles.input}
      />
    </View>
  );
}

/** Raise a complaint: category, optional job, message. Success opens the conversation. */
export function RaiseComplaintForm({
  references,
  onRaised,
}: {
  references: ReferenceOptions | null;
  onRaised: (complaintId: string) => void;
}) {
  const { api } = useApiClients();
  const { pending, state, setState, send } = useIdempotentSend();
  const [category, setCategory] = useState("");
  const [reference, setReference] = useState("");
  const [message, setMessage] = useState("");

  const submit = async () => {
    const next = await send((clientRequestId) =>
      raiseComplaint(api, { category, reference, message, clientRequestId }),
    );
    if (next?.complaintId) {
      // The website leaves this page for the new conversation; a fresh form waits here.
      setCategory("");
      setReference("");
      setMessage("");
      setState({});
      onRaised(next.complaintId);
    }
  };

  return (
    <View style={styles.form}>
      <ChoiceField
        label="What is it about?"
        placeholder="Choose one"
        choices={PARTY_CATEGORIES.driver.map((value) => ({ value, label: CATEGORY_LABELS[value] }))}
        value={category}
        onChange={setCategory}
        disabled={pending}
      />
      <View style={styles.field}>
        <ChoiceField
          label="Which job is this about? (optional)"
          choices={[{ value: "", label: "It’s about something else" }]}
          groups={
            references
              ? [
                  {
                    label: "Jobs",
                    choices: references.campaigns.map((option) => ({
                      value: `campaign:${option.id}`,
                      label: option.label,
                    })),
                  },
                ]
              : []
          }
          value={reference}
          onChange={setReference}
          disabled={pending}
        />
        {references === null ? (
          <AppText style={styles.hint}>
            Your jobs couldn&apos;t be loaded, so you can&apos;t pick one right now. You can still describe it in
            your message.
          </AppText>
        ) : null}
      </View>
      <MessageField
        label="Tell us what happened"
        placeholder="Say what went wrong and what you would like Terrax Media to do."
        value={message}
        onChange={setMessage}
        editable={!pending}
      />
      <Button
        title={pending ? "Sending…" : "Send message"}
        disabled={pending}
        onPress={() => void submit()}
        style={styles.submit}
      />
      <Feedback state={state} />
    </View>
  );
}

/**
 * Add a message to a conversation. The form stays on screen when the new message
 * arrives, so the confirmation remains visible; the field is cleared after a send.
 */
export function ComplaintMessageForm({ complaintId, onSent }: { complaintId: string; onSent: () => void }) {
  const { api } = useApiClients();
  const { pending, state, send } = useIdempotentSend();
  const [message, setMessage] = useState("");
  const submit = async () => {
    const next = await send((clientRequestId) => sendFollowUp(api, { complaintId, message, clientRequestId }));
    if (next?.done) {
      setMessage("");
      onSent();
    }
  };
  return (
    <View style={styles.messageForm}>
      <MessageField
        label="Add a message"
        placeholder="Add anything Customer Service should know."
        value={message}
        onChange={setMessage}
        editable={!pending}
      />
      <Button
        title={pending ? "Sending…" : "Send message"}
        disabled={pending}
        onPress={() => void submit()}
        style={styles.submit}
      />
      <Feedback state={state} />
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: 16 },
  messageForm: { gap: 12 },
  field: { gap: 6 },
  label: { fontSize: 13, lineHeight: 18, fontFamily: fonts.sans, color: colors.muted },
  hint: { ...text.xs, fontFamily: fonts.sans, color: colors.muted },
  input: {
    minHeight: 112,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.edge,
    backgroundColor: colors.raised,
    paddingHorizontal: 12,
    paddingVertical: 8,
    color: colors.ink,
    fontFamily: fonts.sans,
    ...text.sm,
  },
  submit: { alignSelf: "flex-start" },
  error: { ...text.sm, fontFamily: fonts.sans, color: colors.coral },
  done: { ...text.sm, fontFamily: fonts.sans, color: colors.green },
});
