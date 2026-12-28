import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { DISPUTE_MAX_LENGTH } from "@web/lib/driver/earnings-views";
import { Button } from "../../components/Button";
import { Done } from "../../components/Done";
import { Field } from "../../components/Field";
import { FormMessage } from "../../components/FormMessage";
import { submitDispute, type DisputeResult } from "../../earnings/earnings-data";
import { useApiClients } from "../../runtime/hooks";
import { colors } from "../../theme/tokens";

/**
 * The website's `dispute-form.tsx`: one bounded message, submitted once, with the
 * action's own wording. After a submit the trip page reloads, as the website's
 * `revalidatePath` does, so a saved dispute replaces the form; after a
 * lost reply a refresh shows whether it was saved.
 */
export function DisputeForm({
  flagId,
  tripId,
  onSubmitted,
}: {
  flagId: string;
  tripId: string;
  onSubmitted: () => void;
}) {
  const { api } = useApiClients();
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [state, setState] = useState<DisputeResult>({});

  // A ref, so two taps in one frame send one POST. After a saved dispute the form
  // stays disabled until the reloaded trip replaces it.
  const sending = useRef(false);
  const submit = async () => {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    const next = await submitDispute(api, { flagId, tripId, message });
    setState(next);
    if (next.done) return onSubmitted();
    sending.current = false;
    setPending(false);
  };

  return (
    <View style={styles.form}>
      <Field
        label="What happened on this trip?"
        hint="You can send one dispute for this trip. Terrax Media will reply here."
        multiline
        maxLength={DISPUTE_MAX_LENGTH}
        value={message}
        onChangeText={setMessage}
        editable={!pending}
        textAlignVertical="top"
        style={styles.input}
      />
      <Button title={pending ? "Sending…" : "Send dispute"} disabled={pending} onPress={() => void submit()} />
      <FormMessage text={state.error} />
      <Done>{state.done}</Done>
    </View>
  );
}

const styles = StyleSheet.create({
  form: { marginTop: 16, borderTopWidth: 1, borderTopColor: colors.edge, paddingTop: 16, gap: 12 },
  input: { minHeight: 96, paddingVertical: 10 },
});
