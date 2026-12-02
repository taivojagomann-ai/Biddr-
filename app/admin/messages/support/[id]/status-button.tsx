"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";

export function SupportStatusButton({ closed, onToggle }: { closed: boolean; onToggle: () => Promise<{ ok: true } | { error: string }> }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="min-h-11"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await onToggle();
        setBusy(false);
        router.refresh();
      }}
    >
      {closed ? "Reopen conversation" : "Close conversation"}
    </Button>
  );
}
