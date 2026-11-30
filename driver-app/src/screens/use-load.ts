import { useFocusEffect } from "@react-navigation/native";
import { useNetworkState } from "expo-network";
import { useCallback, useEffect, useRef, useState } from "react";

export type Loaded<T> =
  | { state: "loading"; data?: undefined }
  | { state: "ready"; data: T }
  | { state: "error"; data?: undefined; offline?: boolean };

/**
 * Runs a screen's reads and keeps the latest answer only. `reload` keeps what is on
 * screen while it asks again (pull to refresh, retry); a newer request always wins.
 * `enabled: false` skips the reads (a lapsed session has nothing to read with).
 */
export function useLoad<T>(
  loader: () => Promise<T>,
  { enabled = true, key }: { enabled?: boolean; key?: unknown } = {},
): { result: Loaded<T>; reloading: boolean; reload: () => void } {
  const [result, setResult] = useState<Loaded<T>>({ state: "loading" });
  const [reloading, setReloading] = useState(false);
  const generation = useRef(0);
  const latest = useRef(loader);
  latest.current = loader;

  const run = useCallback(
    (keep: boolean) => {
      const mine = ++generation.current;
      if (keep) setReloading(true);
      else setResult({ state: "loading" });
      latest
        .current()
        .then(
          (data) => ({ state: "ready" as const, data }),
          () => ({ state: "error" as const }),
        )
        .then((next) => {
          if (mine !== generation.current) return;
          setResult(next);
          setReloading(false);
        });
    },
    [],
  );

  useEffect(() => {
    if (enabled) run(false);
    return () => {
      generation.current += 1;
    };
  }, [enabled, key, run]);

  const reload = useCallback(() => {
    if (enabled) run(true);
  }, [enabled, run]);

  return { result, reloading, reload };
}

/** Reloads a loaded screen each time its tab comes back into view. */
export function useReloadOnFocus(reload: () => void) {
  const first = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (first.current) first.current = false;
      else reload();
    }, [reload]),
  );
}

/**
 * The website's FreshDriverAuthority for money views: once the app goes offline with
 * the screen open, what it loaded is hidden (the screen shows its offline state, as
 * an error does) and, back online, it reads again and shows data only once a new
 * read succeeds. Only the phone reporting no connection counts as offline; before its
 * first report the state is unknown and counts as online, so money that loaded fine
 * is not hidden by a slow first report. `offline` marks an error that is the phone
 * being offline (hidden data, or a read that failed while offline), for screens whose
 * website page words the two differently.
 */
export function useFreshWhileOnline<T>(result: Loaded<T>, reload: () => void): Loaded<T> {
  const online = useNetworkState().isConnected !== false;
  const [hiddenSince, setHiddenSince] = useState<{ result: Loaded<T> } | null>(null);
  const current = useRef(result);
  current.current = result;
  const wasOnline = useRef(online);

  useEffect(() => {
    if (online === wasOnline.current) return;
    wasOnline.current = online;
    if (!online) setHiddenSince({ result: current.current });
    else reload();
  }, [online, reload]);

  const fresh = hiddenSince !== null && result !== hiddenSince.result && result.state === "ready";
  useEffect(() => {
    if (fresh) setHiddenSince(null);
  }, [fresh]);

  if (hiddenSince && !fresh) return { state: "error", offline: true };
  return !online && result.state === "error" ? { state: "error", offline: true } : result;
}
