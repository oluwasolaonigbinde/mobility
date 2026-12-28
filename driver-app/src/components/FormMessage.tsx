import { Linking, StyleSheet } from "react-native";
import { COMPANY, CONTACT } from "@web/lib/marketing/site";
import { colors, text } from "../theme/tokens";
import { AppText } from "./Text";

/**
 * The website's `components/ui/form-message.tsx`: what a form answers, in plain red or green
 * words with no box. For a signed-out driver, who has no Help page, `contact` makes the
 * "Terrax Media" in it a mail link (`components/ui/contact-text.tsx`).
 */
export function FormMessage({
  tone = "error",
  contact = false,
  text: body,
}: {
  tone?: "error" | "success";
  contact?: boolean;
  text?: string;
}) {
  if (!body) return null;
  const parts = contact ? body.split(COMPANY) : [body];
  return (
    <AppText
      role={tone === "error" ? "alert" : "status"}
      accessibilityLiveRegion="polite"
      style={[styles.text, tone === "error" ? styles.error : styles.success]}
    >
      {parts.map((part, index) => (
        <AppText key={index} style={[styles.text, tone === "error" ? styles.error : styles.success]}>
          {index ? (
            <AppText
              role="link"
              onPress={() => void Linking.openURL(`mailto:${CONTACT.email}`)}
              style={[styles.text, styles.link, tone === "error" ? styles.error : styles.success]}
            >
              {COMPANY}
            </AppText>
          ) : null}
          {part}
        </AppText>
      ))}
    </AppText>
  );
}

const styles = StyleSheet.create({
  text: { ...text.sm },
  error: { color: colors.coral },
  success: { color: colors.green },
  link: { textDecorationLine: "underline" },
});
