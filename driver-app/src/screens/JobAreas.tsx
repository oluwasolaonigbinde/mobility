import { StyleSheet, View } from "react-native";
import type { LoadedDriverCampaignJourney } from "@web/lib/driver/campaign-journey-loader";
import { AppText } from "../components/Text";
import { colors, radius } from "../theme/tokens";

type FrozenJob = NonNullable<LoadedDriverCampaignJourney["visualAssignment"]>["job"];

/**
 * The website's `components/driver/job-areas.tsx`: where to drive and where to avoid,
 * from the job's frozen offer terms. The street map is not ported yet.
 */
export function JobAreas({ job }: { job: FrozenJob }) {
  return (
    <View accessibilityLabel="Job areas" style={styles.section}>
      {job.areas ? (
        <AreaNames title="Where to drive" names={job.areas} look={target} />
      ) : (
        <AppText variant="muted">
          Your job areas couldn&apos;t be loaded. Check Jobs or contact Terrax Media.
        </AppText>
      )}
      {job.excluded === null ? (
        <AppText variant="muted">
          Areas to avoid couldn&apos;t be loaded. Check Jobs or contact Terrax Media before driving.
        </AppText>
      ) : job.excluded.length ? (
        <AreaNames title="Avoid" names={job.excluded} look={avoid} />
      ) : null}
    </View>
  );
}

function AreaNames({
  title,
  names,
  look,
}: {
  title: string;
  names: string[];
  look: typeof target | typeof avoid;
}) {
  return (
    <View>
      <AppText variant="label">{title}</AppText>
      <View style={styles.chips}>
        {names.map((name) => (
          <View key={name} style={[styles.chip, look.chip]}>
            <AppText variant="small" style={look.text}>
              {name}
            </AppText>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 16 },
  chips: { marginTop: 8, flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    borderRadius: radius.full,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
});

const target = StyleSheet.create({
  chip: {
    borderColor: "rgba(37, 111, 26, 0.4)",
    backgroundColor: "rgba(37, 111, 26, 0.1)",
  },
  text: { color: colors.green },
});

const avoid = StyleSheet.create({
  chip: {
    borderColor: "rgba(176, 32, 48, 0.4)",
    backgroundColor: "rgba(176, 32, 48, 0.1)",
  },
  text: { color: colors.coral },
});
