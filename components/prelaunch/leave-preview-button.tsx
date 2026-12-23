"use client";
import { leavePreview } from "@/app/test/actions";

/** Clears the preview cookie, then loads "/" afresh so the page frame matches the visitor's access. */
export function LeavePreviewButton() {
  return (
    <button
      type="button"
      onClick={async () => {
        await leavePreview();
        window.location.assign("/");
      }}
      className="inline-flex min-h-11 items-center px-2 text-chalk underline-offset-4 hover:underline"
    >
      Leave preview
    </button>
  );
}
