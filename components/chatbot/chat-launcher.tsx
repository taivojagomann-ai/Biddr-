import { supportEmail } from "@/lib/chatbot/server";
import { getServerSupabase } from "@/lib/supabase/server";
import { ChatWidget } from "./chat-widget";

/** The support assistant on every page (DECISIONS.md point 19): knows whether the visitor is signed in, and the support email. */
export async function ChatLauncher() {
  const {
    data: { user },
  } = await getServerSupabase().auth.getUser();
  return <ChatWidget signedIn={Boolean(user)} supportEmail={supportEmail()} />;
}
