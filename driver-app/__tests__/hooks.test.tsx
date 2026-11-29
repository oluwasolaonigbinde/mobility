// The hooks only need the runtime they are given; the app's own (native) one stays out.
jest.mock("../src/runtime/app-runtime", () => ({ getAppRuntime: jest.fn() }));

import { act, render, screen, waitFor } from "@testing-library/react-native";
import { AppState, Text } from "react-native";
import {
  RuntimeProvider,
  useApiClients,
  useDriverRuntime,
  usePasswordReset,
  useSession,
  useTrip,
} from "../src/runtime/hooks";
import { SITE_URL } from "./helpers/fake-backend";
import { ASSIGNMENT_ID, boot, captureLogs, createDevice, type Device } from "./helpers/harness";

let logs: ReturnType<typeof captureLogs>;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.restore());

type Api = { session: ReturnType<typeof useSession>; trip: ReturnType<typeof useTrip>; reset: ReturnType<typeof usePasswordReset> };
let api: Api;

function Probe() {
  const session = useSession();
  const trip = useTrip();
  const reset = usePasswordReset();
  api = { session, trip, reset };
  return (
    <Text>
      {session.status}|{trip.state?.capture ?? "none"}|{trip.state?.trip ? "trip" : "idle"}|{reset.state.hasLink ? "link" : "nolink"}
    </Text>
  );
}

async function mount(device: Device) {
  const runtime = boot(device);
  await render(
    <RuntimeProvider runtime={runtime}>
      <Probe />
    </RuntimeProvider>,
  );
  return runtime;
}

describe("screen hooks", () => {
  it("follow the session and the trip, and drive them through the runtime", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    device.backend.resetTokens.set("tok", { userId: user.id, used: false, expired: false });
    await mount(device);
    await waitFor(() => expect(screen.getByText("signed_out|none|idle|nolink")).toBeTruthy());

    await act(async () => {
      await api.trip.start(ASSIGNMENT_ID); // no engine yet: nothing happens
      expect((await api.session.login(user.email, user.password)).status).toBe("signed_in");
    });
    await waitFor(() => expect(screen.getByText("active|off|idle|nolink")).toBeTruthy());

    await act(async () => {
      await api.trip.start(ASSIGNMENT_ID);
    });
    await waitFor(() => expect(screen.getByText("active|running|trip|nolink")).toBeTruthy());
    await act(async () => {
      expect((await api.session.logout()).status).toBe("blocked");
      await api.trip.requestEnd();
      await api.trip.cancelEnd();
      await api.trip.requestEnd();
      await api.trip.confirmEnd();
      await api.trip.resume();
      await api.trip.dismissNotice("none");
    });
    await waitFor(() => expect(screen.getByText("active|off|idle|nolink")).toBeTruthy());

    await act(async () => {
      await api.reset.flow.pasteLink(`${SITE_URL}/reset-password#token=tok`);
    });
    await waitFor(() => expect(screen.getByText("active|off|idle|link")).toBeTruthy());
    await act(async () => {
      await api.session.cancelAccountSwitch();
      expect((await api.session.confirmAccountSwitch()).status).toBe("failed");
      expect((await api.session.changePassword({ currentPassword: "", newPassword: "", confirmPassword: "" })).status).toBe("invalid");
      expect((await api.session.logout()).status).toBe("signed_out");
    });
    await waitFor(() => expect(screen.getByText("signed_out|off|idle|link")).toBeTruthy());
  });

  it("re-checks the session and the trip each time the app comes on screen", async () => {
    const device = createDevice();
    let onChange: ((state: string) => void) | undefined;
    const remove = jest.fn();
    const listen = jest.spyOn(AppState, "addEventListener").mockImplementation(((_event: string, handler: (state: string) => void) => {
      onChange = handler;
      return { remove };
    }) as never);
    const runtime = boot(device);
    const foreground = jest.spyOn(runtime, "foreground");
    const view = await render(
      <RuntimeProvider runtime={runtime}>
        <Probe />
      </RuntimeProvider>,
    );
    await waitFor(() => expect(screen.getByText("signed_out|none|idle|nolink")).toBeTruthy());
    expect(foreground).not.toHaveBeenCalled(); // started without a screen: no server call
    await act(async () => {
      onChange?.("background");
      onChange?.("active");
    });
    expect(foreground).toHaveBeenCalledTimes(1);
    await view.unmount();
    expect(remove).toHaveBeenCalled();

    // Mounted while already on screen: the check runs straight away.
    const original = Object.getOwnPropertyDescriptor(AppState, "currentState")!;
    Object.defineProperty(AppState, "currentState", { value: "active", configurable: true });
    const second = boot(device);
    const onScreen = jest.spyOn(second, "foreground");
    const again = await render(
      <RuntimeProvider runtime={second}>
        <Probe />
      </RuntimeProvider>,
    );
    expect(onScreen).toHaveBeenCalledTimes(1);
    await again.unmount();
    Object.defineProperty(AppState, "currentState", original);
    listen.mockRestore();
  });

  it("refuse to work outside the provider", async () => {
    function Bare() {
      useDriverRuntime();
      return null;
    }
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(async () => render(<Bare />)).rejects.toThrow("RuntimeProvider is missing");
    error.mockRestore();
  });

  it("give the screens the session's two API clients", async () => {
    const listen = jest.spyOn(AppState, "addEventListener").mockReturnValue({ remove: jest.fn() } as never);
    const runtime = boot(createDevice());
    let clients: ReturnType<typeof useApiClients> | undefined;
    function Clients() {
      clients = useApiClients();
      return null;
    }
    await render(
      <RuntimeProvider runtime={runtime}>
        <Clients />
      </RuntimeProvider>,
    );
    expect(clients?.api).toBe(runtime.session.api);
    expect(clients?.publicApi).toBe(runtime.session.publicApi);
    listen.mockRestore();
  });
});
