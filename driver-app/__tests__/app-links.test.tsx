jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);

import { NavigationContainer, createNavigationContainerRef, useRoute } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, render, screen } from "@testing-library/react-native";
import { Linking, Text } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import appConfig, { appLinkIntentFilters } from "../app.config";
import { takeApplicationLink } from "../src/apply/application-link";
import { AppLinks, openAppLink, resetInitialAppLink } from "../src/navigation/app-links";
import { AppConfigProvider } from "../src/navigation/AppConfigContext";
import type { RootStackParamList } from "../src/navigation/types";
import { takeAccountSetupLink } from "../src/session/account-setup";
import { SITE, config, resetHooks, setSession } from "./helpers/screen-hooks";

const FINGERPRINT = Array.from({ length: 32 }, () => "AB").join(":");

beforeEach(() => {
  resetHooks();
  takeApplicationLink();
  takeAccountSetupLink();
});

describe("openAppLink", () => {
  it("hands an account set-up link's token to account setup", () => {
    expect(openAppLink(`${SITE}/driver-account-setup#token=setup-token`, SITE)).toEqual({ screen: "AccountSetup" });
    expect(takeAccountSetupLink()).toEqual({ token: "setup-token" });
    expect(takeApplicationLink()).toBeNull();
  });

  it("hands an application link's token to Apply, with only a valid step hint", () => {
    expect(openAppLink(`${SITE}/apply?step=car#application_access_token=app-token`, SITE)).toEqual({
      screen: "Apply",
      step: "car",
    });
    expect(takeApplicationLink()).toEqual({ token: "app-token", invalid: false });
    expect(openAppLink(`${SITE}/apply?step=admin#application_access_token=a`, SITE)).toEqual({ screen: "Apply" });
    expect(openAppLink(`${SITE}/apply#application_access_token=a&step=car`, SITE)).toEqual({ screen: "Apply" });
  });

  it("opens a link with no usable token as an unavailable link", () => {
    expect(openAppLink(`${SITE}/driver-account-setup`, SITE)).toEqual({ screen: "AccountSetup" });
    expect(takeAccountSetupLink()).toEqual({ token: null });
    expect(openAppLink(`${SITE}/apply?step=details`, SITE)).toEqual({ screen: "Apply", step: "details" });
    expect(takeApplicationLink()).toEqual({ token: null, invalid: true });
  });

  it("opens a fleet's joining link on Apply, without a token", () => {
    expect(openAppLink(`${SITE}/apply?fleet=Zm9v_mFy-LWJhei1xdX`, SITE)).toEqual({
      screen: "Apply",
      fleet: "Zm9v_mFy-LWJhei1xdX",
    });
    expect(takeApplicationLink()).toBeNull();
    // An application's own link is never read as a joining link.
    expect(openAppLink(`${SITE}/apply?fleet=code#application_access_token=a`, SITE)).toEqual({ screen: "Apply" });
    expect(takeApplicationLink()).toEqual({ token: "a", invalid: false });
  });

  it("ignores every other address, the reset-password link above all", () => {
    for (const url of [
      `${SITE}/reset-password#token=reset-token`,
      `https://evil.example/driver-account-setup#token=a`,
      `http://cardvert.example/apply#application_access_token=a`,
      `${SITE}/driver#token=a`,
      `${SITE}/apply/x#application_access_token=a`,
      "cardvert://apply#application_access_token=a",
    ])
      expect(openAppLink(url, SITE)).toBeNull();
    expect(takeAccountSetupLink()).toBeNull();
    expect(takeApplicationLink()).toBeNull();
  });
});

describe("AppLinks", () => {
  const Stack = createNativeStackNavigator<RootStackParamList>();
  function Name() {
    return <Text>{`route:${useRoute().name}`}</Text>;
  }
  let emit: (url: string) => void = () => undefined;

  async function mount(signedIn: boolean, initialUrl: string | null = null) {
    resetInitialAppLink();
    emit = () => undefined;
    jest.spyOn(Linking, "getInitialURL").mockResolvedValue(initialUrl);
    jest.spyOn(Linking, "addEventListener").mockImplementation((_type, handler) => {
      // Others (React Navigation) listen too: every listener hears each link.
      const previous = emit;
      emit = (url) => {
        previous(url);
        handler({ url });
      };
      return { remove: jest.fn() } as never;
    });
    const ref = createNavigationContainerRef<RootStackParamList>();
    return await render(
      <SafeAreaProvider
        initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
      >
        <AppConfigProvider value={config}>
          <NavigationContainer ref={ref}>
            <AppLinks navigation={ref} />
            <Stack.Navigator screenOptions={{ headerShown: false }}>
              {signedIn ? (
                <Stack.Screen name="Portal" component={Name} />
              ) : (
                <>
                  <Stack.Screen name="SignIn" component={Name} />
                  <Stack.Screen name="Apply" component={Name} />
                  <Stack.Screen name="AccountSetup" component={Name} />
                </>
              )}
            </Stack.Navigator>
          </NavigationContainer>
        </AppConfigProvider>
      </SafeAreaProvider>,
    );
  }
  afterEach(() => jest.restoreAllMocks());

  it("opens the link that launched the app, once", async () => {
    setSession({ status: "signed_out", driverId: null });
    const view = await mount(false, `${SITE}/driver-account-setup#token=launch-token`);
    expect(await screen.findByText("route:AccountSetup")).toBeTruthy();
    expect(takeAccountSetupLink()).toEqual({ token: "launch-token" });
    await view.unmount();
    // A remount in the same process never reads the launch link again.
    jest.spyOn(Linking, "getInitialURL").mockClear().mockResolvedValue(`${SITE}/driver-account-setup#token=launch-token`);
    const ref = createNavigationContainerRef<RootStackParamList>();
    await render(
      <AppConfigProvider value={config}>
        <NavigationContainer ref={ref}>
          <AppLinks navigation={ref} />
        </NavigationContainer>
      </AppConfigProvider>,
    );
    expect(Linking.getInitialURL).not.toHaveBeenCalled();
  });

  it("opens a link that arrives while the app is running", async () => {
    setSession({ status: "signed_out", driverId: null });
    await mount(false);
    expect(await screen.findByText("route:SignIn")).toBeTruthy();
    await act(async () => emit(`${SITE}/apply?step=details#application_access_token=run-token`));
    expect(await screen.findByText("route:Apply")).toBeTruthy();
    expect(takeApplicationLink()).toEqual({ token: "run-token", invalid: false });
  });

  it("drops a link, token and all, while a driver is signed in", async () => {
    setSession({ status: "active", driverId: "driver-1" });
    await mount(true);
    expect(await screen.findByText("route:Portal")).toBeTruthy();
    await act(async () => emit(`${SITE}/driver-account-setup#token=dropped-token`));
    expect(screen.getByText("route:Portal")).toBeTruthy();
    expect(takeAccountSetupLink()).toBeNull();
  });
});

describe("App Links build config", () => {
  const original = { ...process.env };
  afterEach(() => {
    process.env = { ...original };
  });

  it("emits no intent filter until a signing key's fingerprint is configured", () => {
    delete process.env.CARDVERT_ANDROID_APP_LINK_SHA256_FINGERPRINT;
    expect(appConfig({ config: {} } as never).android!.intentFilters).toBeUndefined();
    expect(appLinkIntentFilters("  ", "https://cardvert.example")).toBeUndefined();
  });

  it("verifies only /apply and /driver-account-setup on the configured website", () => {
    // EXPO_PUBLIC_ values are inlined when app.config.ts is compiled, so the website is
    // passed in here as the config passes it.
    expect(appLinkIntentFilters(FINGERPRINT.toLowerCase(), "https://cardvert.example")).toEqual([
      {
        action: "VIEW",
        autoVerify: true,
        data: [
          { scheme: "https", host: "cardvert.example", path: "/apply" },
          { scheme: "https", host: "cardvert.example", path: "/driver-account-setup" },
        ],
        category: ["BROWSABLE", "DEFAULT"],
      },
    ]);
    expect(JSON.stringify(appLinkIntentFilters(FINGERPRINT, "https://cardvert.example"))).not.toContain(
      "reset-password",
    );
  });

  it("refuses a malformed fingerprint or a placeholder website", () => {
    expect(() => appLinkIntentFilters("AB:CD", "https://cardvert.example")).toThrow(/fingerprint/);
    expect(() => appLinkIntentFilters(FINGERPRINT, "https://cardvert.invalid")).toThrow(/real website/);
    expect(() => appLinkIntentFilters(FINGERPRINT, "https://cardvert.example:8443")).toThrow(/real website/);
  });
});
