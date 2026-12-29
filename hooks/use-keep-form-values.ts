"use client";
import { useEffect, useRef, type RefObject } from "react";

/**
 * React 19 resets an uncontrolled form when its action finishes, which wiped everything the person typed whenever
 * a save came back with an error. This keeps what was submitted and puts it back when the answer (`state`) arrives.
 * Use it with `<form ref={ref} onSubmit={remember}>` next to `action={...}`; the action still runs as before.
 */
export function useKeepFormValues(ref: RefObject<HTMLFormElement | null>, state: unknown) {
  const saved = useRef<[string, FormDataEntryValue][] | null>(null);

  const remember = () => {
    const form = ref.current;
    saved.current = form ? Array.from(new FormData(form).entries()) : null;
  };

  useEffect(() => {
    const form = ref.current;
    const entries = saved.current;
    if (!form || !entries) return;
    saved.current = null;
    const byName = new Map<string, FormDataEntryValue[]>();
    for (const [name, value] of entries) byName.set(name, [...(byName.get(name) ?? []), value]);
    for (const el of Array.from(form.elements)) {
      if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) || !el.name) continue;
      const values = byName.get(el.name) ?? [];
      if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) el.checked = values.includes(el.value);
      else if (el instanceof HTMLInputElement && (el.type === "hidden" || el.type === "file" || el.type === "submit")) continue;
      else if (values.length && typeof values[0] === "string") el.value = values[0];
    }
  }, [state, ref]);

  return remember;
}
