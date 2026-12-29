import { cookies } from "next/headers";
import { LeavePreviewButton } from "@/components/prelaunch/leave-preview-button";
import { hasPreviewAccess, PREVIEW_COOKIE, prelaunchOn } from "@/lib/prelaunch";

/** The footer's "Leave preview" (only while the pre-launch gate is on and the visitor is in through /test). */
export async function LeavePreview() {
  if (!prelaunchOn() || !(await hasPreviewAccess((await cookies()).get(PREVIEW_COOKIE)?.value))) return null;
  return <LeavePreviewButton />;
}
