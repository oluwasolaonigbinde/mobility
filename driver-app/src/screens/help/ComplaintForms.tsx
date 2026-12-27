import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { components } from "@web/lib/api/schema";
import { COMPLAINT_MESSAGE_MAX_LENGTH } from "@web/lib/complaints/complaint-rules";
import { CATEGORY_LABELS, PARTY_CATEGORIES } from "@web/lib/complaints/labels";
import { Button } from "../../components/Button";
import { ChoiceField } from "../../components/ChoiceField";
import { Done } from "../../components/Done";
import { Field } from "../../components/Field";
import { FormMessage } from "../../components/FormMessage";
import { AppText } from "../../components/Text";
import { raiseComplaint, sendFollowUp, type ComplaintResult } from "../../help/help-data";
import { expoRandom } from "../../platform/expo";
import { useApiClients } from "../../runtime/hooks";

type ReferenceOptions = components["schemas"]["ComplaintReferenceOptions"];

/**
 * The website's complaint forms (`components/complaints/forms.tsx`, driver side): the
 * same fields, labels and limits, and the server actions' rules and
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
  return state.error ? <FormMessage text={state.error} /> : <Done>{state.done}</Done>;
}

function MessageField({
  label,
  value,
  onChange,
  editable,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  editable: boolean;
}) {
  return (
    <Field
      label={label}
      multiline
      maxLength={COMPLAINT_MESSAGE_MAX_LENGTH}
      value={value}
      onChangeText={onChange}
      editable={editable}
      textAlignVertical="top"
      style={styles.input}
    />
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
      {references === null ? (
        <AppText variant="muted">Your jobs couldn&apos;t be loaded. Name the job in your message.</AppText>
      ) : references.campaigns.length ? (
        <ChoiceField
          label="Which job is this about? (optional)"
          choices={[
            { value: "", label: "No particular job" },
            ...references.campaigns.map((option) => ({ value: `campaign:${option.id}`, label: option.label })),
          ]}
          value={reference}
          onChange={setReference}
          disabled={pending}
        />
      ) : null}
      <MessageField
        label="Tell us what happened"
        value={message}
        onChange={setMessage}
        editable={!pending}
      />
      <Button
        title={pending ? "Sending…" : "Send message"}
        disabled={pending}
        onPress={() => void submit()}
      />
      <AppText variant="muted">Terrax Media replies here and you&apos;ll get a notification.</AppText>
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
        label="Your reply"
        value={message}
        onChange={setMessage}
        editable={!pending}
      />
      <Button
        title={pending ? "Sending…" : "Send message"}
        disabled={pending}
        onPress={() => void submit()}
      />
      <Feedback state={state} />
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: 16 },
  messageForm: { gap: 12 },
  input: { minHeight: 112, paddingVertical: 10 },
});
