import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  DRIVER_AGREEMENT_POINTS,
  DRIVER_AGREEMENT_VERSION,
  DRIVER_AGREEMENTS,
} from "@web/lib/driver-agreement";
import { APP_COPY } from "../../screens/app-copy";
import { colors, fonts, text } from "../../theme/tokens";
import { AppText } from "../Text";
import { TextLink } from "../TextLink";

/**
 * The website's `components/driver/driver-agreement.tsx`, with its "I agree" box, for
 * the application and Profile's renewals. "Read the full agreement" opens the
 * agreement in the app over the form (the website opens it in a new tab), so nothing
 * typed in the form is lost.
 */
export function DriverAgreement({
  agreed,
  disabled = false,
  onAgreed,
}: {
  agreed: boolean;
  disabled?: boolean;
  onAgreed: (agreed: boolean) => void;
}) {
  const [reading, setReading] = useState(false);
  return (
    <View role="group" accessibilityLabel="Driver agreement" style={styles.agreement}>
      <AppText style={styles.agreementTitle}>Driver agreement</AppText>
      <View style={styles.points}>
        {DRIVER_AGREEMENT_POINTS.map((point) => (
          <View key={point} style={styles.point}>
            <AppText variant="small">•</AppText>
            <AppText variant="small" style={styles.pointText}>
              {point}
            </AppText>
          </View>
        ))}
      </View>
      <TextLink title="Read the full agreement" onPress={() => setReading(true)} textStyle={styles.link} />
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel="I agree"
        accessibilityState={{ checked: agreed, disabled }}
        disabled={disabled}
        onPress={() => onAgreed(!agreed)}
        style={styles.agree}
      >
        <View style={[styles.box, agreed ? styles.boxChecked : null]}>
          {agreed ? <AppText style={styles.tick}>✓</AppText> : null}
        </View>
        <AppText variant="small">I agree</AppText>
      </Pressable>
      <Modal visible={reading} animationType="slide" onRequestClose={() => setReading(false)}>
        <FullAgreement version={DRIVER_AGREEMENT_VERSION} onClose={() => setReading(false)} />
      </Modal>
    </View>
  );
}

/**
 * The website's `/apply/agreement/[version]` page. Only a version the website has is
 * shown; any other shows the website's "Page not found". "Back" is the app's own: the
 * agreement opens over the form it came from.
 */
export function FullAgreement({ version, onClose }: { version: string; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const sections = Object.hasOwn(DRIVER_AGREEMENTS, version) ? DRIVER_AGREEMENTS[version] : undefined;
  return (
    <ScrollView
      style={styles.page}
      contentContainerStyle={[styles.content, { paddingTop: Math.max(insets.top, 24) + 16 }]}
    >
      <TextLink title={APP_COPY.agreementBack} onPress={onClose} style={styles.back} textStyle={styles.link} />
      {sections ? (
        <>
          <AppText variant="title" style={styles.heading}>
            Driver agreement
          </AppText>
          <AppText variant="muted" style={styles.version}>
            Version {version}
          </AppText>
          {sections.map((section) => (
            <View key={section.title} style={styles.section}>
              <AppText variant="h3">{section.title}</AppText>
              <AppText style={styles.sectionText}>{section.text}</AppText>
            </View>
          ))}
        </>
      ) : (
        <>
          <AppText variant="h1" style={styles.heading}>
            Page not found
          </AppText>
          <AppText variant="muted" style={styles.version}>
            This page doesn&apos;t exist, or you don&apos;t have access to it.
          </AppText>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  agreement: { borderTopWidth: 1, borderColor: colors.edge, paddingTop: 20 },
  agreementTitle: { ...text.base, fontFamily: fonts.sansSemibold, color: colors.ink },
  points: { marginVertical: 12, gap: 8 },
  point: { flexDirection: "row", gap: 8 },
  pointText: { flex: 1 },
  link: { color: colors.green, textDecorationLine: "underline" },
  agree: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 },
  box: {
    width: 20,
    height: 20,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: colors.edgeStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  boxChecked: { backgroundColor: colors.green, borderColor: colors.green },
  tick: { fontSize: 14, lineHeight: 16, color: colors.panel },
  page: { flex: 1, backgroundColor: colors.bg },
  content: { paddingHorizontal: 20, paddingBottom: 40 },
  back: { alignSelf: "flex-start" },
  heading: { marginTop: 24 },
  version: { marginTop: 8 },
  section: { marginTop: 28 },
  sectionText: { marginTop: 8, lineHeight: 26 },
});
