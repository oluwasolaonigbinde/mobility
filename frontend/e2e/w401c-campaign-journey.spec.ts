import { devices, expect, test, type BrowserContext, type Page } from "@playwright/test";

const iphone13Device = devices["iPhone 13"];
const iphone13 = {
  userAgent: iphone13Device.userAgent,
  viewport: iphone13Device.viewport,
  deviceScaleFactor: iphone13Device.deviceScaleFactor,
  isMobile: iphone13Device.isMobile,
  hasTouch: iphone13Device.hasTouch,
};

async function installSession(context: BrowserContext, token: string) {
  await context.addCookies([
    {
      name: "mobility_session",
      value: token,
      url: "http://localhost:3000",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

async function installForegroundPwaCapabilities(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query === "(display-mode: standalone)",
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        register: async () => ({}),
        getRegistration: async () => ({}),
      },
    });
    Object.defineProperty(navigator, "permissions", {
      configurable: true,
      value: {
        query: async () => ({
          state: "granted",
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }),
      },
    });
    const position = {
      coords: {
        latitude: 6.5244,
        longitude: 3.3792,
        accuracy: 8,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: 4,
      },
      timestamp: Date.now(),
    } as GeolocationPosition;
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (success: PositionCallback) => success(position),
        watchPosition: (success: PositionCallback) => {
          success(position);
          return 1;
        },
        clearWatch: () => undefined,
      },
    });
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: async (
          _name: string,
          _options: unknown,
          callback: (lock: object) => Promise<unknown>,
        ) => callback({}),
      },
    });
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: {
        request: async () => {
          const sentinel = new EventTarget() as EventTarget & {
            released: boolean;
            release(): Promise<void>;
          };
          sentinel.released = false;
          sentinel.release = async () => {
            sentinel.released = true;
            sentinel.dispatchEvent(new Event("release"));
          };
          return sentinel;
        },
      },
    });
  });
}

test.describe("W4-01C governed campaign journey", () => {
  test("Pixel 7 approved profile and Home lead to explicit Start and durable End", async ({
    context,
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-chrome", "one Android-profile journey is enough");
    await installSession(context, "w401c-ready");
    await installForegroundPwaCapabilities(page);
    page.on("dialog", (dialog) => dialog.accept());

    await page.goto("/driver/profile");
    await expect(page.getByRole("heading", { name: "Your history" })).toBeVisible();
    await expect(page.getByText("SYN-001", { exact: true })).toBeVisible();
    await expect(page.getByText("Approved", { exact: true })).toBeVisible();
    await page.goto("/driver");
    await expect(page.getByRole("heading", { name: "Synthetic Lagos Campaign" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start trip", exact: true })).toBeEnabled();

    await page.goto("/driver/track");
    const start = page.getByRole("button", { name: "Start trip", exact: true });
    await expect(start).toBeEnabled();
    await start.click();
    await expect(page.getByRole("button", { name: "End trip", exact: true })).toBeEnabled();
    await expect(page.getByTestId("tracking-health")).toContainText("Tracking");

    await page.getByRole("button", { name: "End trip", exact: true }).click();
    await expect(page.getByRole("button", { name: "Start trip", exact: true })).toBeVisible();
  });

  test.describe("iPhone browser profile", () => {
    test.use(iphone13);

    test("degraded evidence authority is visible and cannot imply Start", async ({
      context,
      page,
    }, testInfo) => {
      test.skip(testInfo.project.name !== "chromium", "one iOS-sized browser profile is enough");
      await installSession(context, "w401c-degraded");

      await page.goto("/driver");
      await expect(page.getByText("We couldn't check your car")).toBeVisible();
      await page.goto("/driver/track");
      await expect(page.getByRole("button", { name: /Start trip/ })).toHaveCount(0);
      await expect(page.getByText("We couldn't check your car")).toBeVisible();

      await page.goto("/apply");
      await expect(page.getByRole("navigation", { name: "Application steps" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Start an application" })).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Already have a driver account? Sign in" }),
      ).toBeVisible();
    });
  });
});
