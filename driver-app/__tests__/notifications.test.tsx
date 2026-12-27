jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);

import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { AppState } from "react-native";
import { NotificationBell, NotificationCenterProvider } from "../src/notifications/NotificationCenter";
import { api, renderScreen, resetHooks, setNetwork, setSession } from "./helpers/screen-hooks";

/**
 * The website's `notification-center.test.tsx` (the driver's compact bell), ported to
 * the app's bell and panel: the count polled only on screen, the list only when open,
 * mark read and read all, paging, failures with retry, offline and sign-out.
 */

const COUNT = "/api/v1/notifications/unread-count";
const LIST = "/api/v1/notifications";
const READ = "/api/v1/notifications/{notification_id}/read";
const READ_ALL = "/api/v1/notifications/read-all";

function notice(id: string, patch: Record<string, unknown> = {}) {
  return {
    id,
    type_key: "complaint_answered",
    title: `Notice ${id}`,
    body: `Body ${id}`,
    action_url: null,
    campaign_name: null,
    created_at: "2026-08-24T12:00:00Z",
    read_at: null,
    ...patch,
  };
}

/** A small notification server: unread notices, paged as the API pages them. */
function serve(initial: ReturnType<typeof notice>[], { count }: { count?: () => unknown } = {}) {
  let items = initial;
  api.GET.mockImplementation(
    async (path: string, init?: { params?: { query?: { limit: number; offset: number } } }) => {
      if (path === COUNT) return count ? count() : { data: { unread_count: items.length } };
      if (path === LIST) {
        const { limit, offset } = init!.params!.query!;
        return {
          data: {
            items: items.slice(offset, offset + limit),
            total: items.length,
            limit,
            offset,
          },
        };
      }
      throw new Error(`Unexpected request: ${path}`);
    },
  );
  api.POST.mockImplementation(
    async (path: string, init?: { params?: { path?: { notification_id: string } } }) => {
      if (path === READ) {
        const id = init!.params!.path!.notification_id;
        items = items.filter((item) => item.id !== id);
        return { data: notice(id, { read_at: "2026-08-24T12:00:01Z" }) };
      }
      if (path === READ_ALL) {
        items = [];
        return { data: { unread_count: 0 } };
      }
      throw new Error(`Unexpected request: ${path}`);
    },
  );
}

function Bell() {
  return (
    <NotificationCenterProvider>
      <NotificationBell />
    </NotificationCenterProvider>
  );
}

const bell = () => screen.getByRole("button", { name: /^Notifications/ });
const calls = (path: string) => api.GET.mock.calls.filter(([called]) => called === path).length;

// The app on screen unless a test sends it to the background.
let appState = "active";
let onAppStateChange: ((state: string) => void) | undefined;
const originalAppState = Object.getOwnPropertyDescriptor(AppState, "currentState")!;
beforeEach(() => {
  resetHooks();
  appState = "active";
  Object.defineProperty(AppState, "currentState", {
    get: () => appState,
    configurable: true,
  });
  jest.spyOn(AppState, "addEventListener").mockImplementation(((
    _event: string,
    handler: (state: string) => void,
  ) => {
    onAppStateChange = handler;
    return { remove: jest.fn() };
  }) as never);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  Object.defineProperty(AppState, "currentState", originalAppState);
});

async function moveApp(state: string) {
  appState = state;
  await act(async () => onAppStateChange?.(state));
}

describe("notification bell", () => {
  it("names the bell with the unread count", async () => {
    serve(Array.from({ length: 3 }, (_, index) => notice(`n${index}`)));
    await renderScreen(Bell);
    expect(await screen.findByRole("button", { name: "Notifications, 3 unread" })).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
  });

  it("caps the badge at 99+", async () => {
    serve([], { count: () => ({ data: { unread_count: 150 } }) });
    await renderScreen(Bell);
    expect(await screen.findByText("99+")).toBeTruthy();
  });

  it("polls only the unread count while on screen and reads the list only when opened", async () => {
    jest.useFakeTimers();
    serve([]);
    await renderScreen(Bell);
    await act(async () => undefined);
    expect(calls(COUNT)).toBe(1);
    expect(calls(LIST)).toBe(0);
    await act(async () => jest.advanceTimersByTime(45_000));
    expect(calls(COUNT)).toBe(2);

    // In the background: no reads at all.
    await moveApp("background");
    await act(async () => jest.advanceTimersByTime(90_000));
    expect(calls(COUNT)).toBe(2);

    // Back on screen: read now, then every 45 seconds again.
    await moveApp("active");
    expect(calls(COUNT)).toBe(3);
    await act(async () => jest.advanceTimersByTime(45_000));
    expect(calls(COUNT)).toBe(4);

    await fireEvent.press(bell());
    await act(async () => undefined);
    expect(api.GET).toHaveBeenCalledWith(LIST, {
      params: { query: { limit: 20, offset: 0 } },
    });
  });

  it("reads the open list again when a new notice is counted, once for each count", async () => {
    jest.useFakeTimers();
    let counted = 0;
    const count = () => ({ data: { unread_count: counted } });
    serve([], { count });
    await renderScreen(Bell);
    await fireEvent.press(bell());
    await act(async () => undefined);
    expect(screen.getByText("No new notifications.")).toBeTruthy();

    // The list still lags behind the count: one more read, then a way to try again.
    counted = 1;
    await act(async () => jest.advanceTimersByTime(45_000));
    await act(async () => undefined);
    expect(calls(LIST)).toBe(2);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

    serve([notice("new")], { count });
    api.GET.mockClear();
    await act(async () => jest.advanceTimersByTime(45_000));
    await act(async () => undefined);
    expect(screen.getByText("Notice new")).toBeTruthy();
    expect(calls(LIST)).toBe(1);
  });

  it("opens a notice's page from the whole notice, reads it and closes the panel", async () => {
    serve([
      notice("a", {
        title: "PalmPay Wuse Blitz · Job offer",
        campaign_name: "PalmPay Wuse Blitz",
        action_url: "/driver/earnings",
      }),
      notice("b"),
    ]);
    await renderScreen(Bell);
    await fireEvent.press(bell());
    expect(await screen.findByText("Notice b")).toBeTruthy();
    // Only the notice with somewhere to go is a link.
    expect(screen.getAllByRole("link")).toHaveLength(1);
    // The campaign has its own line, because the sentence doesn't name it.
    expect(screen.getByText("Job offer")).toBeTruthy();
    expect(screen.getByText("PalmPay Wuse Blitz")).toBeTruthy();
    await fireEvent.press(screen.getByRole("link", { name: /^Job offer/ }));
    expect(api.POST).toHaveBeenCalledWith(READ, {
      params: { path: { notification_id: "a" } },
    });
    expect(screen.queryByLabelText("Notifications")).toBeNull();
    expect(await screen.findByText("route:Portal/Earnings")).toBeTruthy();
  });

  it("hides saved read notices and closes the panel without changing anything", async () => {
    serve([notice("unread"), notice("read", { read_at: "2026-08-24T12:00:01Z" })]);
    await renderScreen(Bell);
    await fireEvent.press(bell());
    expect(await screen.findByText("Notice unread")).toBeTruthy();
    expect(screen.queryByText("Notice read")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Close notification panel" }));
    expect(screen.queryByText("Notice unread")).toBeNull();
    expect(api.POST).not.toHaveBeenCalled();
  });

  it.each(["single", "all"])(
    "removes %s read notices and keeps unread paging right",
    async (mode) => {
      serve(Array.from({ length: 42 }, (_, index) => notice(`n${index}`)));
      await renderScreen(Bell);
      await fireEvent.press(bell());
      await screen.findByText("Notice n0");
      expect(screen.getByText("Mark all read includes older ones")).toBeTruthy();
      if (mode === "single") {
        await fireEvent.press(screen.getByRole("button", { name: "Show older" }));
        await screen.findByText("Notice n39");
        await fireEvent.press(screen.getAllByRole("button", { name: "Mark read" })[0]!);
        await waitFor(() => expect(screen.queryByText("Notice n0")).toBeNull());
        expect(api.POST).toHaveBeenCalledWith(READ, {
          params: { path: { notification_id: "n0" } },
        });
        await screen.findByText("Notice n40");
        expect(screen.getAllByText("Notice n20", { exact: true })).toHaveLength(1);
        await waitFor(() =>
          expect(screen.getByRole("button", { name: "Notifications, 41 unread" })).toBeTruthy(),
        );
        await fireEvent.press(screen.getByRole("button", { name: "Show older" }));
        await screen.findByText("Notice n41");
      }
      await fireEvent.press(screen.getByRole("button", { name: "Mark all read" }));
      expect(await screen.findByText("No new notifications.")).toBeTruthy();
      expect(api.POST).toHaveBeenCalledWith(READ_ALL);
      expect(screen.queryByRole("button", { name: "Mark read" })).toBeNull();
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy(),
      );
      expect(screen.queryByRole("button", { name: "Mark all read" })).toBeNull();
    },
  );

  it("shows each notice once when newer ones shift the pages", async () => {
    const first = Array.from({ length: 20 }, (_, index) => notice(`n${index}`));
    let shifted = false;
    api.GET.mockImplementation(
      async (path: string, init?: { params?: { query?: { offset: number } } }) => {
        if (path === COUNT) return { data: { unread_count: 25 } };
        const offset = init!.params!.query!.offset;
        if (offset === 0) return { data: { items: first, total: 25, limit: 20, offset: 0 } };
        shifted = true;
        // A newer notice arrived, so the second page repeats the last of the first.
        return {
          data: {
            items: [first[19]!, notice("n20")],
            total: 26,
            limit: 20,
            offset,
          },
        };
      },
    );
    await renderScreen(Bell);
    await fireEvent.press(bell());
    await screen.findByText("Notice n0");
    await fireEvent.press(screen.getByRole("button", { name: "Show older" }));
    await screen.findByText("Notice n20");
    expect(shifted).toBe(true);
    expect(screen.getAllByText("Notice n19", { exact: true })).toHaveLength(1);
  });

  it("surfaces failed commands with retries", async () => {
    serve([notice("n0")]);
    api.POST.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"));
    await renderScreen(Bell);
    await fireEvent.press(bell());
    await screen.findByText("Notice n0");
    await fireEvent.press(screen.getByRole("button", { name: "Mark read" }));
    expect(await screen.findByText("Couldn't mark it read.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Mark all read" }));
    expect(await screen.findByText("Couldn't mark them read.")).toBeTruthy();
    const [retryOne] = screen.getAllByRole("button", { name: "Try again" });
    await fireEvent.press(retryOne!);
    await waitFor(() => expect(screen.queryByText("Couldn't mark it read.")).toBeNull());
    expect(api.POST).toHaveBeenLastCalledWith(READ, {
      params: { path: { notification_id: "n0" } },
    });
  });

  it("says when the list can't be read, after one retry", async () => {
    serve([]);
    api.GET.mockImplementation(async (path: string) => {
      if (path === COUNT) return { data: { unread_count: 1 } };
      throw new Error("offline");
    });
    await renderScreen(Bell);
    await fireEvent.press(bell());
    expect(await screen.findByText("Your notifications couldn't be loaded.")).toBeTruthy();
    expect(calls(LIST)).toBe(2);
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(calls(LIST)).toBe(4));
  });

  it("hides loaded notices and blocks commands while offline", async () => {
    serve([notice("n0")]);
    await renderScreen(Bell);
    await fireEvent.press(bell());
    await screen.findByText("Notice n0");
    setNetwork({ isConnected: false });
    expect(
      await screen.findByText("You're offline. Reconnect to see your notifications."),
    ).toBeTruthy();
    expect(screen.queryByText("Notice n0")).toBeNull();
    expect(screen.queryByRole("button", { name: "Mark all read" })).toBeNull();
    expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy();
    setNetwork({ isConnected: true });
    expect(await screen.findByText("Notice n0")).toBeTruthy();
  });

  it("drops the driver's notices when the session ends", async () => {
    serve([notice("n0")]);
    await renderScreen(Bell);
    await fireEvent.press(bell());
    await screen.findByText("Notice n0");
    const reads = api.GET.mock.calls.length;
    setSession({ status: "lapsed", lapseReason: "revoked" });
    await waitFor(() => expect(screen.queryByText("Notice n0")).toBeNull());
    expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy();
    expect(api.GET.mock.calls.length).toBe(reads);
  });
});
