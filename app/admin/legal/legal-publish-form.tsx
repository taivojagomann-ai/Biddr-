"use client";
import { useState } from "react";
import { ActionMessage, useAdminAction } from "@/app/admin/auctions/[id]/action-feedback";
import { Button } from "@/components/ui/button";
import { publishLegalDocument } from "./actions";

export function LegalPublishForm() {
  const [doc, setDoc] = useState("terms");
  const [mode, setMode] = useState("now");
  const { run, pending, result } = useAdminAction();
  return (
    <form
      className="mt-4 grid gap-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!window.confirm("Record this publication? Members will be asked to accept it.")) return;
        void run(publishLegalDocument, { doc, mode });
      }}
    >
      <div>
        <label htmlFor="legal-doc" className="text-sm text-mute">Document</label>
        <select id="legal-doc" className="mt-1 h-10 w-full rounded-md border border-line bg-transparent px-3" value={doc} onChange={(e) => setDoc(e.target.value)}>
          <option value="terms">Terms and Conditions</option>
          <option value="bidding">Bidding Terms</option>
          <option value="privacy">Privacy Policy</option>
        </select>
      </div>
      <div>
        <label htmlFor="legal-mode" className="text-sm text-mute">Applies</label>
        <select id="legal-mode" className="mt-1 h-10 w-full rounded-md border border-line bg-transparent px-3" value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="now">From now (first publication)</option>
          <option value="notice">In 15 days, with an email notice to members</option>
        </select>
      </div>
      <div className="flex items-end gap-3 sm:col-span-2">
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Record publication"}</Button>
      </div>
      <div className="sm:col-span-2"><ActionMessage result={result} /></div>
    </form>
  );
}
