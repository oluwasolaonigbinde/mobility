import { useFocusEffect, useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { APPLICATION_COPY, paidToText } from "@web/lib/apply/application-rules";
import {
  APPLICATION_REVIEW_COPY,
  applicationSteps,
  isApplicationStep,
  type ApplicationContinuation,
} from "@web/lib/apply/continuation";
import { PAY_DAY } from "@web/lib/driver/weekly-pay";
import { continueApplication, readJoiningFleet, type ApplicationCar } from "../apply/apply-data";
import {
  APPLY_LINK_COPY,
  onApplicationLink,
  pastedLinkProblem,
  takeApplicationLink,
  type ApplicationLink,
} from "../apply/application-link";
import { BrandWordmark } from "../components/BrandWordmark";
import { Button } from "../components/Button";
import { Field } from "../components/Field";
import { FormMessage } from "../components/FormMessage";
import { Panel } from "../components/Panel";
import { Steps } from "../components/Steps";
import { AppText } from "../components/Text";
import { TextLink } from "../components/TextLink";
import type { RootStackParamList } from "../navigation/types";
import { useApiClients, useEmailLinks } from "../runtime/hooks";
import { APPLICATION_LINK } from "../session/link-parser";
import { colors } from "../theme/tokens";
import { DriverApplicationForms, NewLinkForm, type JoiningFleet } from "./apply/ApplicationForms";
import { ApplyHeading } from "./apply/ApplyHeading";
import { LeaveFleet } from "./apply/LeaveFleet";
import { PersonPayeeForm } from "./apply/PersonPayeeForm";
import { VehicleForm } from "./apply/VehicleForm";
import { Screen } from "./Screen";

/** The website's /apply page (`app/apply/page.tsx`): the brand and the application journey. */
export function ApplyScreen() {
  const navigation = useNavigation();
  const route = useRoute<RouteProp<RootStackParamList, "Apply">>();
  const code = route.params?.fleet;
  const joining = useJoiningFleet(code);
  const withoutFleet = () => navigation.navigate("Apply", { fleet: undefined });
  return (
    <Screen variant="standalone">
      <BrandWordmark />
      {code && !joining ? (
        <>
          <ApplyHeading>Apply to drive</ApplyHeading>
          <Panel style={styles.first}>
            <AppText role="status">Opening your joining link…</AppText>
          </Panel>
        </>
      ) : joining && "problem" in joining ? (
        <>
          <ApplyHeading>Apply to drive</ApplyHeading>
          <Panel style={styles.first}>
            <FormMessage text={joining.problem} />
            <Button title="Apply without a fleet" variant="ghost" onPress={withoutFleet} />
          </Panel>
        </>
      ) : (
        <ApplicationJourney
          requestedStep={route.params?.step}
          fleet={joining && { ...joining, onLeave: withoutFleet }}
          terms={
            <AppText style={styles.terms}>
              There is no waiting list. We accept you once your details, documents and car pass our checks. Pay starts only once a campaign is running on your car. {PAY_DAY}
            </AppText>
          }
        />
      )}
    </Screen>
  );
}

/** The fleet of the joining link that was opened, once read, or why it can't be used. */
function useJoiningFleet(code: string | undefined) {
  const { publicApi } = useApiClients();
  const [read, setRead] = useState<{ code: string; result: { name: string } | { problem: string } }>();
  useEffect(() => {
    if (!code) return;
    let current = true;
    void readJoiningFleet(publicApi, code).then((result) => {
      if (current) setRead({ code, result });
    });
    return () => {
      current = false;
    };
  }, [publicApi, code]);
  if (!code || read?.code !== code) return undefined;
  return "name" in read.result ? { code, name: read.result.name } : read.result;
}

type Continuation = Omit<ApplicationContinuation, "expires_at"> & {
  token: string;
  cars: ApplicationCar[];
  generation: number;
};

/**
 * The website's `app/apply/application-journey.tsx`. The link from the email is pasted
 * ("Paste the link from your email") or handed over by an App Link; only its token is
 * kept, in this screen's memory, and sent only in the request bodies. A newer link
 * replaces the one in use and the older answer is ignored; the link is forgotten when
 * it expires, and everything (the token, the forms and what they hold) goes when the
 * applicant leaves Apply.
 */
export function ApplicationJourney({
  requestedStep,
  fleet,
  terms,
}: {
  requestedStep?: string;
  fleet?: JoiningFleet;
  /** What being accepted means and when pay starts: said on applying and while we check. */
  terms: ReactNode;
}) {
  const { publicApi } = useApiClients();
  const [current, setCurrent] = useState<Continuation>();
  const [checking, setChecking] = useState(isApplicationStep(requestedStep));
  const [failed, setFailed] = useState(false);
  const [linkNeeded, setLinkNeeded] = useState(false);
  const link = useRef<ApplicationLink | null>(null);
  const generation = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const expiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const continueLink = useCallback(
    async (next: ApplicationLink | null, replace: boolean) => {
      if (next || replace) link.current = next;
      const selected = ++generation.current;
      controller.current?.abort();
      clearTimeout(expiry.current);
      setCurrent(undefined);
      const token = link.current?.token;
      if (!token || link.current?.invalid) {
        const invalid = Boolean(link.current?.invalid);
        setChecking(false);
        setFailed(invalid);
        // A missing link can be replaced through the same mailbox recovery flow.
        setLinkNeeded(!invalid && isApplicationStep(requestedStep));
        return;
      }
      const abort = new AbortController();
      controller.current = abort;
      setChecking(true);
      setFailed(false);
      setLinkNeeded(false);
      try {
        const { continuation, cars } = await continueApplication(publicApi, token, abort.signal);
        const { expires_at: expiresAt, ...data } = continuation;
        if (generation.current !== selected || abort.signal.aborted) return;
        if (Date.parse(expiresAt) <= Date.now()) throw new Error("unavailable");
        setCurrent({ ...data, token, cars, generation: selected });
        setChecking(false);
        expiry.current = setTimeout(
          () => {
            link.current = null;
            setCurrent(undefined);
            setFailed(true);
          },
          Math.max(0, Date.parse(expiresAt) - Date.now()),
        );
      } catch {
        if (generation.current !== selected || abort.signal.aborted) return;
        setChecking(false);
        setFailed(true);
      }
    },
    [publicApi, requestedStep],
  );

  useEffect(() => {
    void continueLink(takeApplicationLink(), false);
    const off = onApplicationLink(() => void continueLink(takeApplicationLink(), true));
    return () => {
      off();
      generation.current += 1;
      controller.current?.abort();
      clearTimeout(expiry.current);
    };
  }, [continueLink]);
  // Leaving Apply forgets the link and everything typed with it.
  useFocusEffect(
    useCallback(
      () => () => {
        link.current = null;
        generation.current += 1;
        controller.current?.abort();
        clearTimeout(expiry.current);
        setCurrent(undefined);
      },
      [],
    ),
  );

  const onLink = (next: ApplicationLink) => void continueLink(next, true);
  if (!checking && !current && !failed && !linkNeeded)
    return (
      <DriverApplicationForms
        fleet={fleet}
        terms={terms}
        paste={(sent) => (
          <Panel style={styles.panel}>
            <PasteLink hint={sent ? undefined : APPLY_LINK_COPY.pasteHint} onLink={onLink} />
          </Panel>
        )}
      />
    );
  // Someone past the first step who has no working link: not a step, only a way back in.
  if (failed || linkNeeded)
    return (
      <>
        <ApplyHeading>Continue your application</ApplyHeading>
        <Panel style={styles.first}>
          <FormMessage text={failed ? APPLICATION_COPY.linkUnavailable : undefined} />
          <NewLinkForm />
          <PasteLink onLink={onLink} />
          <SetupLinkNote />
        </Panel>
      </>
    );
  // After a part is sent, the same link is asked where the applicant is now.
  const onSent = () => void continueLink(null, false);
  const opening = isApplicationStep(requestedStep) ? requestedStep : "apply";
  const leave = current?.can_leave_fleet ? (
    <LeaveFleet
      key={current.generation}
      accessToken={current.token}
      fleetName={current.fleet_name!}
      onLeft={onSent}
    />
  ) : null;
  return (
    <>
      <ApplyHeading>Apply to drive</ApplyHeading>
      <View style={styles.steps}>
        <Steps
          label="Application steps"
          items={applicationSteps(current?.step ?? opening, current?.fleet_name ?? fleet?.name ?? null)}
        />
      </View>
      {!current ? (
        <Panel style={styles.panel}>
          <AppText role="status">Opening your application…</AppText>
        </Panel>
      ) : current.step === "review" ? (
        <>
          <AppText variant="h2" style={styles.reviewTitle}>
            {APPLICATION_REVIEW_COPY.title}
          </AppText>
          <AppText role="status" style={styles.body}>
            {APPLICATION_REVIEW_COPY.body}
          </AppText>
          {terms}
        </>
      ) : (
        <Panel style={styles.panel}>
          {current.changes_reason ? (
            <View style={styles.changes}>
              <AppText variant="h2">Changes needed</AppText>
              <AppText style={styles.reason}>{current.changes_reason}</AppText>
            </View>
          ) : null}
          {current.step === "details" ? (
            <>
              {current.fleet_name ? (
                <View>
                  <AppText>{paidToText(current.fleet_name)}</AppText>
                  {leave}
                </View>
              ) : null}
              <PersonPayeeForm
                key={current.generation}
                accessToken={current.token}
                fleetName={current.fleet_name}
                onSent={onSent}
              />
            </>
          ) : (
            <>
              <VehicleForm key={current.generation} accessToken={current.token} cars={current.cars} onSent={onSent} />
              {leave}
            </>
          )}
        </Panel>
      )}
    </>
  );
}

/**
 * The website's note for approved applicants. In the app the set-up link from that
 * email is pasted on the account setup screen, so the note also opens it.
 */
function SetupLinkNote() {
  const navigation = useNavigation();
  return (
    <View>
      <AppText variant="muted">{APPLICATION_COPY.approved}</AppText>
      <TextLink title="Set up your driver account" onPress={() => navigation.navigate("AccountSetup")} />
    </View>
  );
}

/**
 * App only: "Paste the link from your email". The pasted text is read once through the
 * shared link parser (https, this website, `/apply`, the `application_access_token`
 * fragment), the clipboard is cleared if it still holds the link, and the field is
 * emptied: only the token goes on, in memory.
 */
function PasteLink({ hint, onLink }: { hint?: string; onLink: (link: ApplicationLink) => void }) {
  const links = useEmailLinks();
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState<string>();
  const attempt = useRef(0);
  async function paste(text: string) {
    const selected = ++attempt.current;
    setValue(text);
    setProblem(undefined);
    if (!text.trim()) return;
    const result = await links.read(text, APPLICATION_LINK);
    if (selected !== attempt.current) return;
    if (result.ok) {
      setValue("");
      onLink({ token: result.token, invalid: false });
      return;
    }
    const message = pastedLinkProblem(result.problem);
    if (message) setProblem(message);
    else {
      // The right page with no usable token: an unavailable link, as the website shows it.
      setValue("");
      onLink({ token: null, invalid: true });
    }
  }
  return (
    <Field
      label={APPLY_LINK_COPY.pasteAction}
      hint={hint}
      value={value}
      onChangeText={(text) => void paste(text)}
      autoCapitalize="none"
      autoCorrect={false}
      keyboardType="url"
      textContentType="URL"
      importantForAutofill="no"
      placeholder="https://"
      error={problem}
    />
  );
}

const styles = StyleSheet.create({
  terms: { marginTop: 12 },
  steps: { marginTop: 24 },
  panel: { marginTop: 20, padding: 24, gap: 20 },
  /** Straight under the heading, as on the website. */
  first: { marginTop: 24, padding: 24, gap: 20 },
  reviewTitle: { marginTop: 32 },
  body: { marginTop: 8 },
  changes: { borderLeftWidth: 4, borderLeftColor: colors.terraxGold, paddingLeft: 16 },
  reason: { marginTop: 4 },
});
