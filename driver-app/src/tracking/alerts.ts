import * as Notifications from "expo-notifications";
import { FAULT_ALERTS, LAPSE_ALERT_BODY, LAPSE_ALERT_TITLE } from "../engine/copy";

/**
 * Alerting notifications: separate from the quiet, ongoing tracking notice, on their
 * own high-importance channel so they make a sound and show on the lock screen. They
 * carry fixed wording only, never trip data.
 */

export type AlertKind = "lapse" | "location_permission" | "location_off" | "another_device" | "storage";

export interface AlertSink {
  show(kind: AlertKind): void;
  clear(kind: AlertKind): void;
}

/** The alerting channel; the recorder's readiness check looks it up by this id. */
export const ALERT_CHANNEL_ID = "trip-alerts";

const CONTENT: Readonly<Record<AlertKind, { title: string; body: string }>> = {
  lapse: { title: LAPSE_ALERT_TITLE, body: LAPSE_ALERT_BODY },
  location_permission: FAULT_ALERTS.location_permission!,
  location_off: FAULT_ALERTS.location_off!,
  another_device: FAULT_ALERTS.another_device!,
  storage: FAULT_ALERTS.storage!,
};

let prepared: Promise<unknown> | null = null;

function prepare(): Promise<unknown> {
  prepared ??= (async () => {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
    await Notifications.setNotificationChannelAsync(ALERT_CHANNEL_ID, {
      name: "Trip alerts",
      importance: Notifications.AndroidImportance.HIGH,
    });
  })().catch(() => {
    prepared = null;
  });
  return prepared;
}

export const expoAlerts: AlertSink = {
  show(kind) {
    void prepare()
      .then(() =>
        Notifications.scheduleNotificationAsync({
          identifier: `cardvert-${kind}`,
          content: CONTENT[kind],
          trigger: { channelId: ALERT_CHANNEL_ID },
        }),
      )
      .catch(() => undefined);
  },
  clear(kind) {
    void Notifications.dismissNotificationAsync(`cardvert-${kind}`).catch(() => undefined);
  },
};
