import { useEffect, useRef } from "react";

/**
 * For a form that says each problem at its own field: when an answer comes back with problems, it
 * goes to the first one, so nobody is left at the button wondering whether anything was sent.
 */
export function useFocusFirstError(answer: unknown) {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    form.current?.querySelector<HTMLElement>("[aria-invalid=true], [data-invalid] input")?.focus();
  }, [answer]);
  return form;
}
