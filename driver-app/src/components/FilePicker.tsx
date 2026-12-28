import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { pickDocument } from "../platform/files";
import type { PickedDocument } from "../profile/document-upload";
import { APP_COPY } from "../screens/app-copy";
import { colors, fonts, radius, text } from "../theme/tokens";
import { Button } from "./Button";
import { AppText } from "./Text";

export type FilePickerState = "idle" | "uploading" | "checking" | "uploaded" | "failed";

const stateText: Record<Exclude<FilePickerState, "idle">, string> = {
  uploading: "Uploading…",
  checking: "Checking file…",
  uploaded: "Uploaded",
  failed: "Upload failed",
};

/**
 * The website's `components/ui/file-picker.tsx`: the label, the chosen file's name, its
 * upload state, and Remove. A browser's file input offers the camera and the phone's
 * files from one button; the app shows both. `types` is the website's `accept`. The file itself is the form's.
 */
export function FilePicker({
  label,
  reason,
  types,
  file,
  state = "idle",
  disabled = false,
  onFile,
}: {
  label: string;
  /** Why this file is asked for again, read before choosing one. */
  reason?: string;
  types: readonly string[];
  file: PickedDocument | undefined;
  state?: FilePickerState;
  disabled?: boolean;
  onFile: (file: PickedDocument | undefined) => void;
}) {
  const [problem, setProblem] = useState<string>();
  async function pick(source: "camera" | "files") {
    setProblem(undefined);
    try {
      const result = await pickDocument(source, types);
      if (!result) return;
      if ("denied" in result) setProblem(APP_COPY.documentCameraDenied);
      else onFile(result.document);
    } catch {
      setProblem(APP_COPY.documentPickFailed);
    }
  }
  return (
    <View role="group" accessibilityLabel={label} style={styles.wrap}>
      <AppText variant="label">{label}</AppText>
      {reason ? <AppText style={styles.reason}>{reason}</AppText> : null}
      <View style={[styles.box, state === "failed" ? styles.failed : null]}>
        {file || state !== "idle" ? (
          <View style={styles.name}>
            {file ? (
              <AppText variant="small" numberOfLines={2}>
                {file.name}
              </AppText>
            ) : null}
            {state !== "idle" ? (
              <AppText
                style={[
                  styles.state,
                  state === "failed" ? styles.stateFailed : state === "uploaded" ? styles.stateDone : null,
                ]}
              >
                {stateText[state]}
              </AppText>
            ) : null}
          </View>
        ) : null}
        <View style={styles.buttons}>
          <Button
            title={APP_COPY.takeDocumentPhoto}
            variant="ghost"
            disabled={disabled}
            accessibilityLabel={`${APP_COPY.takeDocumentPhoto}: ${label}`}
            onPress={() => void pick("camera")}
          />
          <Button
            title={APP_COPY.chooseDocumentFile}
            variant="ghost"
            disabled={disabled}
            accessibilityLabel={`${APP_COPY.chooseDocumentFile}: ${label}`}
            onPress={() => void pick("files")}
          />
          {file ? (
            <Button
              title="Remove"
              variant="ghost"
              disabled={disabled}
              accessibilityLabel={`Remove: ${label}`}
              onPress={() => onFile(undefined)}
            />
          ) : null}
        </View>
      </View>
      {problem ? (
        <AppText role="alert" style={styles.problem}>
          {problem}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  box: {
    minHeight: 56,
    borderWidth: 1,
    borderColor: colors.edge,
    borderRadius: radius.lg,
    backgroundColor: colors.raised,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
  },
  failed: { borderColor: "rgba(176, 32, 48, 0.6)" },
  name: { gap: 2 },
  state: { ...text.xs, fontFamily: fonts.sans, color: colors.muted },
  stateFailed: { color: colors.coral },
  stateDone: { color: colors.green },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  reason: { ...text.sm, color: colors.coral },
  problem: { ...text.xs, color: colors.coral },
});
