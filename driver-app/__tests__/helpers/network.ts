/**
 * A stand-in for expo-network, which has no native module under Jest. jest.setup.ts
 * mocks it with this for every test; `setNetwork` reports a connection change and
 * `{}` is "not reported yet" (the money guard treats that as online).
 */
import { act, useSyncExternalStore } from "react";

type NetworkReport = { isConnected?: boolean; isInternetReachable?: boolean };
let network: NetworkReport = {};
const listeners = new Set<() => void>();

export function setNetwork(next: NetworkReport) {
  network = next;
  act(() => {
    for (const listener of listeners) listener();
  });
}

export function resetNetwork() {
  network = {};
  listeners.clear();
}

export const networkModule = {
  useNetworkState: () =>
    useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => network,
    ),
};
