import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { District } from "@web/lib/driver/usual-areas";
import { Button } from "../../components/Button";
import { UsualAreasField } from "../../components/driver/UsualAreasField";
import { Field } from "../../components/Field";
import { AppText } from "../../components/Text";
import { saveProfile } from "../../profile/profile-data";
import { useApiClients } from "../../runtime/hooks";
import { colors, text } from "../../theme/tokens";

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
  const sending = useRef(false);

  async function submit() {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    try {
      const failed = await saveProfile(api, {
        license_number: licence,
        usual_areas: areas,
        country_code: defaults.country_code || "NG",
      });
      setError(failed);
      if (!failed) onSaved();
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
        onChangeText={setLicence}
        placeholder="e.g. ABJ-DL-042931"
        autoComplete="off"
        autoCorrect={false}
      />
      <UsualAreasField chosen={areas} onChange={setAreas} />
      {error ? (
        <AppText role="alert" style={styles.error}>
          {error}
        </AppText>
      ) : null}
      <Button
        title={pending ? "Saving…" : "Save details"}
        size="large"
        disabled={pending}
        onPress={() => void submit()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: 16 },
  error: { ...text.xs, color: colors.coral },
});
