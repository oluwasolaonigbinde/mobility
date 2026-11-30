/**
 * A stand-in for `src/runtime/hooks` so screen tests drive the screens through the
 * same hook shapes without the engine or session behind them (those have their own
 * tests). Use it with:
 *
 *   jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);
 */
import { NavigationContainer, useRoute } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { render } from "@testing-library/react-native";
import type { ComponentType, ReactNode } from "react";
import { act, useSyncExternalStore } from "react";
import { Text } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { EngineState } from "../../src/engine/sync-engine";
import { AppConfigProvider } from "../../src/navigation/AppConfigContext";
import type { RootStackParamList } from "../../src/navigation/types";
import { takePastedLink, type EmailLinkKind } from "../../src/session/link-parser";
import { PasswordResetFlow } from "../../src/session/password-reset";
import type { SessionState } from "../../src/session/session";
import { resetNetwork } from "./network";

export { setNetwork } from "./network";

export const SITE = "https://cardvert.example";
export const config = { apiBaseUrl: "https://api.cardvert.example", websiteBaseUrl: SITE };

export function engineState(patch: Partial<EngineState> = {}): EngineState {
  return {
    storageReady: true,
    trip: null,
    serverTripVerified: false,
    startUncertain: false,
    authorityUncertain: false,
    startedElsewhere: false,
    capture: "off",
    captureStop: null,
    faults: [],
    busy: false,
    isSending: false,
    online: true,
    sessionUsable: true,
    blockers: [],
    endConfirmation: null,
    syncedCount: 0,
    bufferedCount: 0,
    deadLetterCount: 0,
    rejectedSampleCount: 0,
    quarantinedSampleCount: 0,
    rejectionCodes: [],
    recordedMiles: null,
    gps: "idle",
    lastFixAccuracyM: null,
    notices: [],
    ...patch,
  };
}

interface Snapshot {
  session: SessionState;
  engine: EngineState | null;
}

const listeners = new Set<() => void>();
let snapshot: Snapshot;

function publish(next: Snapshot) {
  snapshot = next;
  act(() => {
    for (const listener of listeners) listener();
  });
}

export function setSession(patch: Partial<SessionState>) {
  publish({ ...snapshot, session: { ...snapshot.session, ...patch } });
}

export function setEngine(engine: EngineState | null) {
  publish({ ...snapshot, engine });
}

export const actions = {
  login: jest.fn(),
  confirmAccountSwitch: jest.fn(),
  cancelAccountSwitch: jest.fn(),
  logout: jest.fn(),
  changePassword: jest.fn(),
  start: jest.fn(),
  resume: jest.fn(),
  requestEnd: jest.fn(),
  confirmEnd: jest.fn(),
  cancelEnd: jest.fn(),
  dismissNotice: jest.fn(),
};

export const api = { GET: jest.fn(), POST: jest.fn(), PUT: jest.fn(), PATCH: jest.fn() };
export const publicApi = { GET: jest.fn(), POST: jest.fn() };
export const clipboard = { getString: jest.fn(), setString: jest.fn() };

/** Fresh state before each test: an active driver with an empty engine, connection not yet reported. */
export function resetHooks() {
  resetNetwork();
  for (const action of Object.values(actions)) action.mockReset().mockResolvedValue(undefined);
  for (const client of [api, publicApi]) {
    client.GET.mockReset();
    client.POST.mockReset();
  }
  api.PUT.mockReset();
  api.PATCH.mockReset();
  clipboard.getString.mockReset().mockResolvedValue("");
  clipboard.setString.mockReset().mockResolvedValue(undefined);
  listeners.clear();
  snapshot = {
    session: { status: "active", driverId: "driver-1", lapseReason: null, accountSwitchPending: false },
    engine: engineState(),
  };
}
resetHooks();

const useSnapshot = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => snapshot,
  );

export const hooksModule = {
  RuntimeProvider: ({ children }: { children: ReactNode }) => children,
  useDriverRuntime: () => {
    throw new Error("Screens use the hooks, not the runtime");
  },
  useApiClients: () => ({ api, publicApi }),
  useSession: () => ({ ...useSnapshot().session, ...actions }),
  useTrip: () => ({ state: useSnapshot().engine, ...actions }),
  // The real link parser and clipboard clearing, on the fake clipboard.
  useEmailLinks: () => ({ read: (text: string, kind: EmailLinkKind) => takePastedLink(text, SITE, kind, clipboard) }),
  usePasswordReset: () => {
    // The real flow, on a fake API: its link parsing and messages are the screen's.
    const flow = (resetFlow ??= new PasswordResetFlow(publicApi as never, SITE, clipboard));
    const state = useSyncExternalStore(
      (listener) => flow.subscribe(listener),
      () => flow.getState(),
    );
    return { state, flow };
  },
};
let resetFlow: PasswordResetFlow | null = null;
export function resetPasswordFlow() {
  resetFlow = null;
}

const Stack = createNativeStackNavigator<RootStackParamList>();

/** Where navigation went: every other route renders its own name. */
function RouteName() {
  const route = useRoute();
  const params = route.params as { screen?: string } | undefined;
  return <Text>{`route:${route.name}${params?.screen ? `/${params.screen}` : ""}`}</Text>;
}

const ROUTES: (keyof RootStackParamList)[] = [
  "SignIn",
  "ForgotPassword",
  "ResetPassword",
  "Apply",
  "AccountSetup",
  "ChangePassword",
  "Portal",
  "PhoneCheck",
  "TrackingSetup",
];

export function wrap(children: ReactNode) {
  return (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <AppConfigProvider value={config}>
        <NavigationContainer>{children}</NavigationContainer>
      </AppConfigProvider>
    </SafeAreaProvider>
  );
}

/** Renders one screen as the first route, with every other route as a named stub. */
export function renderScreen(
  Screen: ComponentType,
  as: keyof RootStackParamList = "Splash",
  initialParams?: Record<string, unknown>,
) {
  return render(
    wrap(
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        <Stack.Screen name={as} component={Screen} initialParams={initialParams as never} />
        {ROUTES.filter((name) => name !== as).map((name) => (
          <Stack.Screen key={name} name={name} component={RouteName} />
        ))}
      </Stack.Navigator>,
    ),
  );
}
