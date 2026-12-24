import { Pressable, StyleSheet, View } from "react-native";
import {
  DISTRICT_NAMES,
  DISTRICTS,
  USUAL_AREAS_HINT,
  USUAL_AREAS_LABEL,
  type District,
} from "@web/lib/driver/usual-areas";
import { colors, radius, text } from "../../theme/tokens";
import { AppText } from "../Text";

/** The website's `components/driver/usual-areas-field.tsx`: a tick box for each district. */
export function UsualAreasField({
  chosen,
  error,
  onChange,
}: {
  chosen: readonly District[];
  error?: string;
  onChange: (areas: District[]) => void;
}) {
  return (
    <View role="group" accessibilityLabel={USUAL_AREAS_LABEL} style={styles.wrap}>
      <AppText variant="label">{USUAL_AREAS_LABEL}</AppText>
      <AppText variant="muted">{USUAL_AREAS_HINT}</AppText>
      <View style={styles.boxes}>
        {DISTRICTS.map((district) => {
          const checked = chosen.includes(district);
          return (
            <Pressable
              key={district}
              accessibilityRole="checkbox"
              accessibilityLabel={DISTRICT_NAMES[district]}
              accessibilityState={{ checked }}
              onPress={() => onChange(checked ? chosen.filter((area) => area !== district) : [...chosen, district])}
              style={[styles.choice, error ? styles.choiceError : null]}
            >
              <View style={[styles.box, checked ? styles.boxChecked : null]}>
                {checked ? <AppText style={styles.tick}>✓</AppText> : null}
              </View>
              <AppText variant="small" style={styles.name}>
                {DISTRICT_NAMES[district]}
              </AppText>
            </Pressable>
          );
        })}
      </View>
      {error ? (
        <AppText accessibilityRole="alert" style={styles.error}>
          {error}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  boxes: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 8 },
  choice: {
    width: "48.5%",
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: colors.edge,
    borderRadius: radius.lg,
    backgroundColor: colors.raised,
  },
  choiceError: { borderColor: "rgba(176, 32, 48, 0.6)" },
  box: {
    width: 20,
    height: 20,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: colors.edge,
    alignItems: "center",
    justifyContent: "center",
  },
  boxChecked: { backgroundColor: colors.green, borderColor: colors.green },
  tick: { fontSize: 14, lineHeight: 16, color: colors.panel },
  name: { flexShrink: 1 },
  error: { ...text.xs, color: colors.coral },
});
