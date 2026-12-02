"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { closePostAuction } from "../../actions";
import { ActionMessage, FieldNote, useAdminAction } from "./action-feedback";
import { Label } from "./section";

/** Close an open post-auction window, with a reason kept in the admin log. */
export function PostAuctionCloseForm({ auctionId }: { auctionId: string }) {
  const [reason, setReason] = useState("");
  const { run, pending, result, fieldErrors: fe } = useAdminAction();
  return (
    <form
      className="space-y-3 border-t border-line pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        void run(closePostAuction, { auctionId, reason });
      }}
    >
      <div>
        <Label htmlFor="post-auction-reason">Reason for closing (kept in the admin log)</Label>
        <Input id="post-auction-reason" value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={fe.reason ? true : undefined} />
        <FieldNote error={fe.reason} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="outline" disabled={pending}>
          {pending ? "Closing…" : "Close the sale after the auction"}
        </Button>
        <ActionMessage result={result} />
      </div>
    </form>
  );
}
