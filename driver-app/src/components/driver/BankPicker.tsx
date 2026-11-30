import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { filterBanks, type Bank } from "@web/lib/driver/document-renewals";
import type { ApiClient } from "../../api/client";
import { readBanks } from "../../profile/profile-data";
import { colors, text } from "../../theme/tokens";
import { Button } from "../Button";
import { ChoiceField } from "../ChoiceField";
import { Field } from "../Field";
import { AppText } from "../Text";

/**
 * The website's `components/driver/bank-picker.tsx`: search, then choose from the named
 * list. The list is the same public read for Profile and for an applicant; `api` is the
 * client the screen already uses for its other calls.
 */
export function BankPicker({
  api,
  disabled,
  value,
  onBank,
}: {
  api: ApiClient;
  disabled: boolean;
  value: string;
  onBank: (code: string) => void;
}) {
  const [banks, setBanks] = useState<Bank[]>([]);
  const [query, setQuery] = useState("");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    readBanks(api)
      .then((result) => {
        if (current) {
          setBanks(result);
          setFailed(false);
        }
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [api, attempt]);
  const filtered = filterBanks(banks, query);
  const selected = banks.find((bank) => bank.code === value);
  const choices = [
    ...(selected && !filtered.some((bank) => bank.code === value) ? [selected] : []),
    ...filtered,
  ].map((bank) => ({ value: bank.code, label: bank.name }));
  return (
    <View style={styles.banks}>
      <Field
        label="Search banks"
        value={query}
        onChangeText={setQuery}
        editable={!disabled}
        placeholder="Type your bank's name"
        autoCorrect={false}
      />
      <ChoiceField
        label="Bank"
        placeholder="Choose your bank"
        choices={choices}
        value={value}
        onChange={onBank}
        disabled={disabled || !banks.length}
      />
      {!banks.length && !failed ? (
        <AppText role="status" variant="muted">
          Loading banks…
        </AppText>
      ) : null}
      {banks.length && !filtered.length ? (
        <AppText role="status" variant="muted">
          No banks found. Try another name.
        </AppText>
      ) : null}
      {failed ? (
        <View role="alert" style={styles.bankError}>
          <AppText style={styles.error}>We couldn&apos;t load banks.</AppText>
          <Button
            title="Try again"
            variant="ghost"
            onPress={() => {
              setFailed(false);
              setAttempt(attempt + 1);
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banks: { gap: 8 },
  bankError: { gap: 4 },
  error: { ...text.sm, color: colors.coral },
});
