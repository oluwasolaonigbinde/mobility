import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useEffect, useRef, useState } from "react";

export type Loaded<T> =
  | { state: "loading"; data?: undefined }
  | { state: "ready"; data: T }
  | { state: "error"; data?: undefined };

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
