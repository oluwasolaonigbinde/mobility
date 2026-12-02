"use client";

import Link from "next/link";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { PortalIcon } from "@/components/brand/portal-icon";

interface ToastOptions {
  href?: string;
  linkLabel?: string;
}
interface ToastItem extends ToastOptions {
  id: number;
  message: string;
}

const ToastContext = createContext<(message: string, options?: ToastOptions) => void>(() => {});

/** Confirms a finished action in one polite live region; each message clears after 6 s. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(0);
  const timers = useRef(new Map<number, number>());
  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
  }, []);
  const toast = useCallback(
    (message: string, options: ToastOptions = {}) => {
      const id = ++next.current;
      setItems((current) => [...current.slice(-2), { id, message, ...options }]);
      timers.current.set(
        id,
        window.setTimeout(() => dismiss(id), 6000),
      );
    },
    [dismiss],
  );
  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((timer) => window.clearTimeout(timer));
  }, []);
  return (
    <ToastContext.Provider value={toast}>
      {children}
      <div role="status" aria-live="polite" className="staff-toasts">
        {items.map((item) => (
          <p key={item.id} className="staff-toast">
            <PortalIcon name="check" className="size-[18px]" />
            <span className="flex-1">{item.message}</span>
            {item.href ? (
              <Link href={item.href} onClick={() => dismiss(item.id)}>
                {item.linkLabel ?? "Open"}
              </Link>
            ) : null}
          </p>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
