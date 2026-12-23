"use client";
import { useEffect } from "react";
import { useFormState, useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { enterPreview, type PreviewState } from "./actions";

function Submit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} className="w-full sm:w-auto">
      Continue
    </Button>
  );
}

export function PreviewForm() {
  const [state, action] = useFormState<PreviewState, FormData>(enterPreview, {});
  useEffect(() => {
    if (state.done) window.location.assign("/");
  }, [state.done]);
  return (
    <form action={action} className="mt-6 max-w-sm space-y-4" noValidate>
      <div>
        <label htmlFor="preview-password" className="block text-sm font-semibold">
          Password
        </label>
        <Input
          id="preview-password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          aria-invalid={state.error ? true : undefined}
          aria-describedby={state.error ? "preview-error" : undefined}
          className="mt-1.5"
        />
        {state.error ? (
          <p id="preview-error" role="alert" className="mt-2 text-sm text-status-danger">
            {state.error}
          </p>
        ) : null}
      </div>
      <Submit />
    </form>
  );
}
