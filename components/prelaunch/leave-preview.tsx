import { cookies } from "next/headers";
import { leavePreview } from "@/app/test/actions";
import { hasPreviewAccess, PREVIEW_COOKIE, prelaunchOn } from "@/lib/prelaunch";

/** The footer's "Leave preview" (only while the pre-launch gate is on and the visitor is in through /test). */
export async function LeavePreview() {
  if (!prelaunchOn() || !(await hasPreviewAccess(cookies().get(PREVIEW_COOKIE)?.value))) return null;
  return (
    <form action={leavePreview}>
      <button type="submit" className="inline-flex min-h-11 items-center px-2 text-chalk underline-offset-4 hover:underline">
        Leave preview
      </button>
    </form>
  );
}
