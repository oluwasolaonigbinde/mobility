import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { checkAccountName, type BankCheck } from "../../apply/apply-data";
import { Button } from "../../components/Button";
import { BankPicker } from "../../components/driver/BankPicker";
import { Field } from "../../components/Field";
import { AppText } from "../../components/Text";
import { useApiClients } from "../../runtime/hooks";
import { colors, text } from "../../theme/tokens";

/** What the website's form reads from this section's fields when it sends. */
export interface BankDetails {
  bank_code: string;
  account_number: string;
  account_name: string;
  bank_check_receipt: string;
  account_name_confirmed: boolean;
  /** "failed" while the check's own error is showing. */
  bank_check_outcome: "" | "failed" | BankCheck["outcome"];
}

export const NO_BANK_DETAILS: BankDetails = {
  bank_code: "",
  account_number: "",
  account_name: "",
  bank_check_receipt: "",
  account_name_confirmed: false,
  bank_check_outcome: "",
};

/**
 * The website's `components/driver/application-bank-details.tsx`: choose the bank, type
 * the 10-digit number, and the account name is checked with the application token. A
 * name the bank gives is confirmed with "This is me"; only when the check is
 * unavailable may the applicant type the name. The details live in this section's
 * state and the form's memory only: `onDetails` hands them to the form, and
 * `onEdit` tells it the applicant changed something (the website's form `onChange`).
 */
export function ApplicationBankDetails({
  accessToken,
  onDetails,
  onEdit,
}: {
  accessToken: string;
  onDetails: (details: BankDetails) => void;
  onEdit: () => void;
}) {
  const { publicApi } = useApiClients();
  const [bank, setBank] = useState("");
  const [number, setNumber] = useState("");
  const [check, setCheck] = useState<BankCheck>();
  const [confirmed, setConfirmed] = useState(false);
  const [typedName, setTypedName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [previousAccessToken, setPreviousAccessToken] = useState(accessToken);
  const generation = useRef(0);
  if (previousAccessToken !== accessToken) {
    setPreviousAccessToken(accessToken);
    setCheck(undefined);
    setConfirmed(false);
    setTypedName("");
    setError(undefined);
    setPending(false);
  }
  function invalidate() {
    generation.current += 1;
    setCheck(undefined);
    setConfirmed(false);
    setTypedName("");
    setError(undefined);
    setPending(false);
  }
  useEffect(() => {
    const current = ++generation.current;
    if (!bank || !/^[0-9]{10}$/.test(number) || !accessToken.trim()) return;
    const timer = setTimeout(async () => {
      setPending(true);
      try {
        const result = await checkAccountName(publicApi, {
          application_access_token: accessToken.trim(),
          bank_code: bank,
          account_number: number,
        });
        if (generation.current === current) setCheck(result);
      } catch (caught) {
        if (generation.current === current)
          setError(caught instanceof Error ? caught.message : "We couldn't check your account. Try again.");
      } finally {
        if (generation.current === current) setPending(false);
      }
    }, 350);
    return () => {
      clearTimeout(timer);
      generation.current += 1;
    };
  }, [bank, number, accessToken, attempt, publicApi]);

  const accountName =
    check?.outcome === "resolved" ? (check.account_name ?? "") : check?.outcome === "unavailable" ? typedName : "";
  // Before the next press can be read, so the form always has what is on the screen.
  useLayoutEffect(() => {
    onDetails({
      bank_code: bank,
      account_number: number,
      account_name: accountName,
      bank_check_receipt: check?.bank_check_receipt ?? "",
      account_name_confirmed: confirmed,
      bank_check_outcome: check?.outcome ?? (error ? "failed" : ""),
    });
  }, [bank, number, accountName, check, confirmed, error, onDetails]);

  return (
    <View role="group" accessibilityLabel="Bank details" style={styles.section}>
      <BankPicker
        api={publicApi}
        disabled={false}
        value={bank}
        onBank={(code) => {
          onEdit();
          invalidate();
          setBank(code);
        }}
      />
      <Field
        label="Account number (10 digits)"
        value={number}
        onChangeText={(value) => {
          onEdit();
          invalidate();
          setNumber(value);
        }}
        keyboardType="number-pad"
        maxLength={10}
        autoComplete="off"
        autoCorrect={false}
        importantForAutofill="no"
      />
      {pending ? (
        <AppText role="status" variant="muted">
          Checking account name…
        </AppText>
      ) : null}
      {check?.outcome === "resolved" ? (
        <View style={styles.resolved}>
          <AppText role="status" variant="small">
            Account name{"\n"}
            <AppText variant="label">{check.account_name}</AppText>
          </AppText>
          {confirmed ? (
            // As tall as the button it replaces, so nothing below moves.
            <View style={styles.confirmed}>
              <AppText role="status" style={styles.confirmedText}>
                Confirmed
              </AppText>
            </View>
          ) : (
            <Button title="This is me" variant="ghost" onPress={() => setConfirmed(true)} />
          )}
        </View>
      ) : null}
      {check?.outcome === "unavailable" ? (
        <>
          <AppText variant="muted">
            We can&apos;t check the name right now. Enter it as shown on your bank account.
          </AppText>
          <Field
            label="Name on bank account"
            value={typedName}
            onChangeText={(value) => {
              onEdit();
              setTypedName(value);
            }}
            autoComplete="off"
            autoCorrect={false}
            importantForAutofill="no"
          />
        </>
      ) : null}
      {error ? (
        <View style={styles.error}>
          <AppText role="alert" style={styles.errorText}>
            {error}
          </AppText>
          <Button
            title="Try again"
            variant="ghost"
            onPress={() => {
              invalidate();
              setAttempt(attempt + 1);
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 16 },
  resolved: { gap: 8 },
  confirmed: { minHeight: 44, justifyContent: "center" },
  confirmedText: { ...text.sm, color: colors.green },
  error: { gap: 4 },
  errorText: { ...text.sm, color: colors.coral },
});
