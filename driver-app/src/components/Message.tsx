import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { colors, radius, text } from "../theme/tokens";
import { AppText } from "./Text";

type Tone = "error" | "success" | "plain";

/**
 * The website's inline form messages: the coral `role="alert"` box
 * (`border-coral/40 bg-coral/10 text-coral rounded-lg border`), the green
 * `role="status"` box, and the plain bordered status line (`border-edge`).
 * The role sits on the message text, so links and buttons inside stay reachable.
 */
export function Message({
  tone,
  text: body,
  children,
}: {
  tone: Tone;
  text: string;
  children?: ReactNode;
}) {
  return (
    <View style={[styles.box, boxStyle[tone]]}>
      <AppText
        role={tone === "error" ? "alert" : "status"}
        accessibilityLiveRegion="polite"
        style={[styles.text, textStyle[tone]]}
      >
        {body}
      </AppText>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: radius.lg, paddingHorizontal: 14, paddingVertical: 10, gap: 8 },
  text: { ...text.sm },
});

const boxStyle = StyleSheet.create({
  error: { borderColor: "rgba(176, 32, 48, 0.4)", backgroundColor: "rgba(176, 32, 48, 0.1)" },
  success: { borderColor: "rgba(37, 111, 26, 0.4)", backgroundColor: "rgba(37, 111, 26, 0.1)" },
  plain: { borderColor: colors.edge, backgroundColor: colors.panel },
});

const textStyle = StyleSheet.create({
  error: { color: colors.coral },
  success: { color: colors.green },
  plain: { color: colors.ink },
});
