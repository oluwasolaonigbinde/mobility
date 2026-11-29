import { StyleSheet, View } from "react-native";
import type { LoadedDriverCampaignJourney } from "@web/lib/driver/campaign-journey-loader";
import { AppText } from "../components/Text";
import { colors, radius } from "../theme/tokens";

type FrozenJob = NonNullable<LoadedDriverCampaignJourney["visualAssignment"]>["job"];

/**
 * The "Job areas" part of the website's JobVisual (components/driver/job-visual.tsx):
 * where to drive and where to avoid, from the job's frozen offer terms. The artwork
 * is the Jobs screen's (jobs/JobArtwork.tsx); the street map is not ported yet. `flush`
 * drops the section's own border, inside the Jobs card's bordered advert block.
 */
export function JobAreas({ job, flush = false }: { job: FrozenJob; flush?: boolean }) {
  return (
    <View accessibilityLabel="Job areas" style={[styles.section, flush ? styles.flush : null]}>
      <AppText variant="label">Where to drive</AppText>
      {job.areas ? (
        <View style={styles.chips}>
          {job.areas.map((name) => (
            <View key={name} style={[styles.chip, styles.target]}>
              <AppText variant="small">{name}</AppText>
            </View>
          ))}
        </View>
      ) : (
        <AppText variant="muted" style={styles.gap}>
          Your job areas couldn&apos;t be loaded. Check Jobs or contact Terrax Media.
        </AppText>
      )}
      {job.excluded === null ? (
        <AppText variant="muted" style={styles.gapLarge}>
          Areas to avoid couldn&apos;t be loaded. Check Jobs or contact Terrax Media before driving.
        </AppText>
      ) : job.excluded.length ? (
        <View style={styles.gapLarge}>
          <AppText variant="label">Avoid</AppText>
          <View style={styles.chips}>
            {job.excluded.map((name) => (
              <View key={name} style={[styles.chip, styles.avoid]}>
                <AppText variant="small" style={styles.avoidText}>
                  {name}
                </AppText>
              </View>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    marginTop: 16,
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.edge,
    backgroundColor: "#f3f8f0",
  },
  flush: { marginTop: 0, borderWidth: 0, borderRadius: 0 },
  chips: { marginTop: 8, flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { borderRadius: radius.full, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 6 },
  target: { borderColor: "rgba(37, 111, 26, 0.15)", backgroundColor: "#ffffff" },
  avoid: { borderColor: "#edc8cd", backgroundColor: "#fff1f2" },
  avoidText: { color: "#9c2330" },
  gap: { marginTop: 8 },
  gapLarge: { marginTop: 12 },
});
