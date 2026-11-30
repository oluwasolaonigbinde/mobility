import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Button } from "../../components/Button";
import { Field } from "../../components/Field";
import { AppText } from "../../components/Text";
import { saveProfile } from "../../profile/profile-data";
import { useApiClients } from "../../runtime/hooks";
import { colors, text } from "../../theme/tokens";

/**
 * The website's `profile/profile-form.tsx` and `updateProfileAction`: licence number
 * and city, the country kept as saved (Nigeria when none is), the action's checks and
 * messages. A save reloads the Profile, as the website's `revalidatePath` does.
 */
export function ProfileDetailsForm({
  defaults,
  onSaved,
}: {
  defaults: { license_number: string; service_city: string; country_code: string };
  onSaved: () => void;
}) {
  const { api } = useApiClients();
  const [licence, setLicence] = useState(defaults.license_number);
  const [city, setCity] = useState(defaults.service_city);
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
        service_city: city,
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
      <Field
        label="City you drive in"
        value={city}
        onChangeText={setCity}
        maxLength={128}
        placeholder="e.g. Abuja"
      />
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
