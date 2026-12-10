import { ReacceptDialog } from "@/components/legal/reaccept-dialog";
import { getLegalStatus } from "@/lib/legal";
import { getServerSupabase } from "@/lib/supabase/server";

/** Shows the acceptance dialog to a signed-in member who hasn't accepted the Terms or Privacy Policy that apply now. */
export async function ReacceptGate() {
  const supabase = getServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const status = await getLegalStatus(supabase);
  if (!status?.needs_reaccept || status.docs.length === 0) return null;
  return <ReacceptDialog docs={status.docs} />;
}
