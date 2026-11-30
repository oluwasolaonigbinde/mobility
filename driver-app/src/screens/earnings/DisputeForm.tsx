import { useRef, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { DISPUTE_MAX_LENGTH } from "@web/lib/driver/earnings-views";
import { Button } from "../../components/Button";
import { AppText } from "../../components/Text";
import { submitDispute, type DisputeResult } from "../../earnings/earnings-data";
import { useApiClients } from "../../runtime/hooks";
import { colors, fonts, radius, text } from "../../theme/tokens";

/**
 * The website's `dispute-form.tsx`: one bounded message, submitted once, with the
 * action's own wording. After a submit the trip page reloads, as the website's
 * `revalidatePath` does, so a saved dispute replaces the form; a lost reply says
 * "Could not reach the server." and a reload shows whether it was saved.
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
      <AppText style={styles.label}>What should staff review?</AppText>
      <TextInput
        accessibilityLabel="Dispute message"
        placeholder="Explain what happened on this trip"
        placeholderTextColor={colors.faint}
        multiline
        maxLength={DISPUTE_MAX_LENGTH}
        value={message}
        onChangeText={setMessage}
        editable={!pending}
        textAlignVertical="top"
        style={styles.input}
      />
      <View style={styles.footer}>
        <AppText style={styles.hint}>You can submit one dispute for this trip. Staff will reply here.</AppText>
        <Button title={pending ? "Submitting…" : "Submit dispute"} disabled={pending} onPress={() => void submit()} />
      </View>
      <View accessibilityLiveRegion="polite">
        {state.error ? (
          <AppText role="alert" style={styles.error}>
            {state.error}
          </AppText>
        ) : null}
        {state.done && !state.error ? <AppText style={styles.done}>✓ {state.done}</AppText> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  form: { marginTop: 16, gap: 8 },
  label: { fontSize: 13, lineHeight: 18, fontFamily: fonts.sans, color: colors.muted },
  input: {
    minHeight: 96,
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
  footer: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  hint: { flex: 1, fontSize: 13, lineHeight: 18, fontFamily: fonts.sans, color: colors.faint },
  error: { ...text.sm, fontFamily: fonts.sans, color: colors.coral },
  done: { ...text.sm, fontFamily: fonts.sans, color: colors.green },
});
