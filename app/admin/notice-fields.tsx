"use client";
import { Textarea } from "@/components/ui/textarea";
import { NOTICE_CATEGORY_KEYS, NOTICE_CATEGORY_LABELS, type NoticeCategory } from "@/lib/notice-shared";

export type NoticeValue = { category: NoticeCategory | ""; note: string };
export const EMPTY_NOTICE: NoticeValue = { category: "", note: "" };
/** The reason is complete: a category, and a message when the category is "Other". */
export const noticeReady = (v: NoticeValue) => v.category !== "" && (v.category !== "other" || v.note.trim().length >= 5);

/**
 * The reason fields of a statement of reasons: a category and a message. The people affected get both
 * (by notification and email) with what it means for them and how to challenge it.
 */
export function NoticeFields({
  idPrefix,
  value,
  onChange,
  hint = "The people affected see this.",
}: {
  idPrefix: string;
  value: NoticeValue;
  onChange: (v: NoticeValue) => void;
  hint?: string;
}) {
  return (
    <div className="space-y-3">
      <div>
        <label htmlFor={`${idPrefix}-category`} className="mb-1.5 block text-sm font-semibold">
          Reason
        </label>
        <select
          id={`${idPrefix}-category`}
          className="min-h-11 w-full rounded-md border border-line bg-ink px-3 text-sm"
          value={value.category}
          onChange={(e) => onChange({ ...value, category: e.target.value as NoticeCategory | "" })}
        >
          <option value="">Choose a reason</option>
          {NOTICE_CATEGORY_KEYS.map((k) => (
            <option key={k} value={k}>
              {NOTICE_CATEGORY_LABELS[k]}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`${idPrefix}-note`} className="mb-1.5 block text-sm font-semibold">
          Message ({hint.charAt(0).toLowerCase() + hint.slice(1).replace(/\.$/, "")})
        </label>
        <Textarea
          id={`${idPrefix}-note`}
          rows={3}
          maxLength={1000}
          value={value.note}
          onChange={(e) => onChange({ ...value, note: e.target.value })}
          placeholder={value.category === "other" ? "Explain the reason (required)." : "Optional: add what the people affected should know."}
        />
      </div>
    </div>
  );
}
