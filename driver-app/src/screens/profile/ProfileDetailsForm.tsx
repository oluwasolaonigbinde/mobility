import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { areaNames, USUAL_AREAS_LABEL, type District } from "@web/lib/driver/usual-areas";
import { Button } from "../../components/Button";
import { Done } from "../../components/Done";
import { UsualAreasField } from "../../components/driver/UsualAreasField";
import { Field } from "../../components/Field";
import { FormMessage } from "../../components/FormMessage";
import { AppText } from "../../components/Text";
import { TextLink } from "../../components/TextLink";
import { saveProfile } from "../../profile/profile-data";
import { useApiClients } from "../../runtime/hooks";

/**
 * The website's `profile/profile-form.tsx` and `updateProfileAction`: licence number
 * and usual areas, the country kept as saved (Nigeria when none is), the action's checks and
 * messages. A save reloads the Profile, as the website's `revalidatePath` does.
 */
export function ProfileDetailsForm({
  defaults,
  onSaved,
}: {
  defaults: { license_number: string; usual_areas: District[]; country_code: string };
  onSaved: () => void;
}) {
  const { api } = useApiClients();
  const [licence, setLicence] = useState(defaults.license_number);
  const [areas, setAreas] = useState(defaults.usual_areas);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  /** Until the next edit. */
  const [saved, setSaved] = useState(false);
  // A driver with no area can't be offered a job, so the boxes are there at once.
  const [choosing, setChoosing] = useState(!defaults.usual_areas.length);
  const sending = useRef(false);

  async function submit() {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    setSaved(false);
    try {
      const failed = await saveProfile(api, {
        license_number: licence,
        usual_areas: areas,
        country_code: defaults.country_code || "NG",
      });
      setError(failed);
      if (!failed) {
        setSaved(true);
        onSaved();
      }
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return (
    <View style={styles.form}>
      <Field
        label="Licence number"
        value={licence}
        onChangeText={(value) => {
          setSaved(false);
          setLicence(value);
        }}
        autoComplete="off"
        autoCorrect={false}
      />
      {choosing ? (
        <UsualAreasField
          chosen={areas}
          onChange={(next) => {
            setSaved(false);
            setAreas(next);
          }}
        />
      ) : (
        <View style={styles.areas}>
          <View style={styles.areaNames}>
            <AppText variant="label">{USUAL_AREAS_LABEL}</AppText>
            <AppText variant="small">{areaNames(areas)}</AppText>
          </View>
          <TextLink
            title="Change"
            role="button"
            accessibilityLabel="Change usual areas"
            onPress={() => setChoosing(true)}
          />
        </View>
      )}
      <FormMessage text={error} />
      <Button
        title={pending ? "Saving…" : "Save details"}
        disabled={pending}
        onPress={() => void submit()}
      />
      <Done>{saved ? "Saved" : null}</Done>
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: 16 },
  areas: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  areaNames: { flexShrink: 1, gap: 4 },
});
