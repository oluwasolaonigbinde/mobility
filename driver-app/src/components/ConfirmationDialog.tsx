import { Modal, StyleSheet, View } from "react-native";
import { colors } from "../theme/tokens";
import { Button } from "./Button";
import { AppText } from "./Text";

/**
 * The website's `components/ui/confirmation-dialog.tsx`: a modal alert dialog with a
 * title, a description, Cancel first and the confirming action. The back button
 * cancels unless the action is under way.
 */
export function ConfirmationDialog({
  open,
  onOpenChange,
  title,
  description,
  cancelLabel,
  confirmLabel,
  onConfirm,
  pending = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  cancelLabel: string;
  confirmLabel: string;
  onConfirm: () => void;
  pending?: boolean;
}) {
  if (!open) return null;
  return (
    <Modal transparent animationType="fade" visible onRequestClose={() => {
        if (!pending) onOpenChange(false);
      }}>
      <View style={styles.backdrop}>
        <View role="alertdialog" aria-modal accessibilityLabel={title} style={styles.dialog}>
          <AppText variant="h3">{title}</AppText>
          <AppText variant="muted" style={styles.description}>
            {description}
          </AppText>
          {/* Stacked on a phone, as the website's dialog is below its `sm` width. */}
          <View style={styles.actions}>
            <Button title={cancelLabel} variant="ghost" disabled={pending} onPress={() => onOpenChange(false)} />
            <Button
              title={pending ? "Working…" : confirmLabel}
              variant="danger"
              disabled={pending}
              onPress={onConfirm}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 16,
    backgroundColor: "rgba(255, 255, 255, 0.8)",
  },
  dialog: {
    width: "100%",
    maxWidth: 384,
    alignSelf: "center",
    borderWidth: 1,
    borderColor: "rgba(176, 32, 48, 0.4)",
    borderRadius: 12,
    backgroundColor: colors.panel,
    padding: 20,
  },
  description: { marginTop: 8 },
  actions: { marginTop: 20, gap: 8 },
});
