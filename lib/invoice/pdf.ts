import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { COUNTRY_NAMES } from "@/lib/countries";
import type { InvoiceRow } from "./issue";
import type { ReceiptRow } from "@/lib/receipts/issue";

// Fonts (both SIL Open Font License; the licences are in lib/invoice/fonts):
// - Archivo, the website's font: Regular for body text, Bold for labels, names, table headers and line totals,
//   and Archivo Expanded ExtraBold (the wide style the site uses for headings) for the "Biddr" wordmark, the
//   document title and the grand total.
// - Liberation Sans stays as the fallback for any character Archivo lacks (Cyrillic, Greek, some symbols), so a
//   name such as "Жанна" or "Λάμπρος" prints instead of showing blanks. It is embedded only when a document needs it.
// Every font is embedded as a subset, so a PDF carries only the glyphs it uses.
const FONT_DIR = join(process.cwd(), "lib", "invoice", "fonts");
type FontKey = "regular" | "bold" | "display" | "fallbackRegular" | "fallbackBold";
interface FontAsset {
  bytes: Uint8Array;
  has: (codePoint: number) => boolean;
}
// The file names are spelled out here (not looked up) so the build traces them into the serverless bundles.
const readFont = async (bytes: Promise<Buffer>): Promise<FontAsset> => {
  const data = new Uint8Array(await bytes);
  const parsed = fontkit.create(data);
  return { bytes: data, has: (cp) => parsed.hasGlyphForCodePoint(cp) };
};
let assets: Promise<Record<FontKey, FontAsset>> | null = null;
const loadFonts = () =>
  (assets ??= Promise.all([
    readFont(readFile(join(FONT_DIR, "Archivo-Regular.ttf"))),
    readFont(readFile(join(FONT_DIR, "Archivo-Bold.ttf"))),
    readFont(readFile(join(FONT_DIR, "ArchivoExpanded-ExtraBold.ttf"))),
    readFont(readFile(join(FONT_DIR, "LiberationSans-Regular.ttf"))),
    readFont(readFile(join(FONT_DIR, "LiberationSans-Bold.ttf"))),
  ]).then(([regular, bold, display, fallbackRegular, fallbackBold]) => ({ regular, bold, display, fallbackRegular, fallbackBold })));

/** A typeface: the main font, and Liberation Sans for the characters the main font lacks. */
interface Face {
  main: PDFFont;
  mainHas: (codePoint: number) => boolean;
  fallback: PDFFont | null;
  fallbackHas: (codePoint: number) => boolean;
}
interface Faces {
  regular: Face;
  bold: Face;
  display: Face;
}

/** Embeds the fonts a document uses. Liberation Sans is only embedded when some printed text needs it. */
async function embedFaces(doc: PDFDocument, printed: string): Promise<Faces> {
  const a = await loadFonts();
  doc.registerFontkit(fontkit);
  const needFallback = [...printed].some((ch) => !a.regular.has(ch.codePointAt(0)!) || !a.bold.has(ch.codePointAt(0)!) || !a.display.has(ch.codePointAt(0)!));
  const embed = (key: FontKey) => doc.embedFont(a[key].bytes, { subset: true });
  const [regular, bold, display] = await Promise.all([embed("regular"), embed("bold"), embed("display")]);
  const [fbRegular, fbBold] = needFallback ? await Promise.all([embed("fallbackRegular"), embed("fallbackBold")]) : [null, null];
  return {
    regular: { main: regular, mainHas: a.regular.has, fallback: fbRegular, fallbackHas: a.fallbackRegular.has },
    bold: { main: bold, mainHas: a.bold.has, fallback: fbBold, fallbackHas: a.fallbackBold.has },
    display: { main: display, mainHas: a.display.has, fallback: fbBold, fallbackHas: a.fallbackBold.has },
  };
}

/** The text split into runs, each in the font that has its characters. A character in neither font prints as "?". */
function runs(s: string, face: Face): { font: PDFFont; text: string }[] {
  const out: { font: PDFFont; text: string }[] = [];
  for (const raw of s) {
    // Control characters (a stray line break in a name) would break the layout: they print as a space.
    const ch = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(raw) ? " " : raw;
    const cp = ch.codePointAt(0)!;
    let font = face.main;
    let c = ch;
    if (!face.mainHas(cp)) {
      if (face.fallback && face.fallbackHas(cp)) font = face.fallback;
      else c = "?";
    }
    const last = out[out.length - 1];
    if (last && last.font === font) last.text += c;
    else out.push({ font, text: c });
  }
  return out;
}
const widthOf = (s: string, face: Face, size: number) => runs(s, face).reduce((w, r) => w + r.font.widthOfTextAtSize(r.text, size), 0);

const money = new Intl.NumberFormat("en-GB", { style: "currency", currency: "EUR", minimumFractionDigits: 2 });
export const formatCents = (cents: number) => money.format(cents / 100);
const formatDate = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Tallinn" }).format(new Date(iso));
const countryName = (code: string) => (COUNTRY_NAMES as Record<string, string>)[code] ?? code;
/** 0% only ever means reverse charge (every country's standard rate is above 0). */
const vatLabel = (rate: number, country: string) =>
  Number(rate) === 0 ? "VAT 0% (reverse charge)" : `VAT ${rateText(rate)} (${countryName(country)})`;
const rateText = (rate: number) => `${Number(rate).toLocaleString("en-GB", { maximumFractionDigits: 2 })}%`;

const INK = rgb(0.06, 0.06, 0.07);
const MUTE = rgb(0.38, 0.38, 0.42);
const LINE = rgb(0.85, 0.85, 0.87);
const SIGNAL = rgb(0.85, 0.27, 0.04);
/** The "Test mode" marking: a darker orange than the brand's, so the small text has a contrast of 6:1 on white. */
const TEST = rgb(0.72, 0.2, 0);
type Color = ReturnType<typeof rgb>;

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const LEFT = 56;
const RIGHT = PAGE_W - 56;
const TOP = PAGE_H - 64;
/** Nothing is drawn below this line except the footer (a second page starts when the content reaches it). */
const BOTTOM = 84;
/** The right-hand column (dates, "Bill to", totals) starts this far from the right margin. */
const COL_W = 230;
const COL_X = RIGHT - COL_W;

/** Splits text into lines that fit `width`. A word wider than the line (a long e-mail address) is broken. */
function wrap(s: string, face: Face, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  const push = (l: string) => lines.push(l);
  for (const word of s.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (widthOf(next, face, size) <= width) {
      line = next;
      continue;
    }
    if (line) push(line);
    line = "";
    // The word on its own is too wide: break it where it no longer fits.
    let rest = word;
    while (widthOf(rest, face, size) > width && [...rest].length > 1) {
      const chars = [...rest];
      let n = chars.length - 1;
      while (n > 1 && widthOf(chars.slice(0, n).join(""), face, size) > width) n -= 1;
      push(chars.slice(0, n).join(""));
      rest = chars.slice(n).join("");
    }
    line = rest;
  }
  if (line) push(line);
  return lines.length ? lines : [""];
}

/** The largest size, at most `size`, at which `s` is no wider than `width` (display text only: never below 60%). */
function fitSize(s: string, face: Face, size: number, width: number): number {
  const w = widthOf(s, face, size);
  return w <= width ? size : Math.max(size * 0.6, (size * width) / w);
}

interface TextOptions {
  face?: Face;
  size?: number;
  color?: Color;
  align?: "left" | "right" | "center";
}

/**
 * The drawing surface shared by the invoice, credit note and receipt: A4 pages, the text and rule helpers, the
 * footer on every page, and a second page when the content is longer than one.
 */
function canvas(doc: PDFDocument, faces: Faces, o: { footer: string; continued: string }) {
  let page: PDFPage = doc.addPage([PAGE_W, PAGE_H]);
  const footerLines = wrap(o.footer, faces.regular, 9, RIGHT - LEFT);
  const stampFooter = (p: PDFPage) => {
    footerLines.forEach((l, i) => {
      const x = (PAGE_W - widthOf(l, faces.regular, 9)) / 2;
      drawRuns(p, l, x, 36 + (footerLines.length - 1 - i) * 11.5, faces.regular, 9, MUTE);
    });
  };
  const text = (s: string, x: number, yy: number, t: TextOptions = {}) => {
    const face = t.face ?? faces.regular;
    const size = t.size ?? 10;
    const w = widthOf(s, face, size);
    drawRuns(page, s, t.align === "right" ? x - w : t.align === "center" ? x - w / 2 : x, yy, face, size, t.color ?? INK);
  };
  const rule = (yy: number) => page.drawLine({ start: { x: LEFT, y: yy }, end: { x: RIGHT, y: yy }, thickness: 0.75, color: LINE });
  /** Makes room for `need` points below `y`: starts a second page when the content would reach the footer. */
  const room = (y: number, need: number): number => {
    if (y - need >= BOTTOM) return y;
    stampFooter(page);
    page = doc.addPage([PAGE_W, PAGE_H]);
    text(o.continued, LEFT, TOP, { face: faces.bold, size: 10, color: MUTE });
    return TOP - 30;
  };
  /** A wrapped paragraph at `x`; returns the y below it. */
  const paragraph = (s: string, y: number, t: TextOptions & { x?: number; width?: number; lineHeight?: number } = {}): number => {
    const size = t.size ?? 10;
    const lh = t.lineHeight ?? Math.round(size * 1.4 * 2) / 2;
    for (const l of wrap(s, t.face ?? faces.regular, size, t.width ?? RIGHT - LEFT)) {
      y = room(y, lh);
      text(l, t.x ?? LEFT, y, t);
      y -= lh;
    }
    return y;
  };
  return {
    faces,
    text,
    rule,
    room,
    paragraph,
    get page() {
      return page;
    },
    finish: () => stampFooter(page),
  };
}
type Canvas = ReturnType<typeof canvas>;

function drawRuns(page: PDFPage, s: string, x: number, y: number, face: Face, size: number, color: Color) {
  let cx = x;
  for (const r of runs(s, face)) {
    page.drawText(r.text, { x: cx, y, size, font: r.font, color });
    cx += r.font.widthOfTextAtSize(r.text, size);
  }
}

/** The "Biddr" wordmark (left) and the document title (right), in the website's wide heading style. */
function header(c: Canvas, y: number, title: string, testNote: string | null): number {
  const { display } = c.faces;
  const markW = widthOf("Biddr", display, 24);
  c.text("Biddr", LEFT, y, { face: display, size: 24 });
  c.page.drawCircle({ x: LEFT + markW + 4, y: y + 2.5, size: 2.6, color: SIGNAL });
  const t = title.toUpperCase();
  c.text(t, RIGHT, y + 2, { face: display, size: fitSize(t, display, 18, RIGHT - LEFT - markW - 40), align: "right" });
  y -= 22;
  if (testNote) c.text(testNote, RIGHT, y, { face: c.faces.bold, size: 10, color: TEST, align: "right" });
  return y - 26;
}

/** Label (left, small, grey) and value (right, bold) rows in the right-hand column; a long value wraps. Returns the y below. */
function metaRows(c: Canvas, y: number, rows: [string, string][]): number {
  const { regular, bold } = c.faces;
  for (const [k, v] of rows) {
    const valueW = Math.max(90, COL_W - widthOf(k, regular, 9) - 12);
    const lines = wrap(v, bold, 10, valueW);
    c.text(k, COL_X, y, { size: 9, color: MUTE });
    lines.forEach((l, i) => c.text(l, RIGHT, y - i * 12, { face: bold, size: 10, align: "right" }));
    y -= 16 + (lines.length - 1) * 12;
  }
  return y;
}

/** A block of lines in a column, first line bold; long lines wrap. Returns the y below. */
function party(c: Canvas, y: number, x: number, width: number, label: string, lines: string[]): number {
  c.text(label, x, y, { face: c.faces.bold, size: 9, color: MUTE });
  y -= 15;
  lines.forEach((l, i) => {
    y = c.paragraph(l, y, { x, width, face: i === 0 ? c.faces.bold : c.faces.regular, lineHeight: 14 });
  });
  return y;
}

/** The description / amount table: a header row, the description (wrapped, bold) with its amount, and grey sub-lines. */
function lineItem(c: Canvas, y: number, o: { amountHeader: string; description: string; amount: string; sub: string[] }): number {
  const { bold } = c.faces;
  c.text("Description", LEFT, y, { face: bold, size: 9, color: MUTE });
  c.text(o.amountHeader, RIGHT, y, { face: bold, size: 9, color: MUTE, align: "right" });
  y -= 8;
  c.rule(y);
  y -= 18;
  const amountW = widthOf(o.amount, bold, 11);
  const descWidth = RIGHT - LEFT - Math.max(120, amountW + 20);
  c.text(o.amount, RIGHT, y, { face: bold, size: 11, align: "right" });
  y = c.paragraph(o.description, y, { face: bold, size: 11, width: descWidth, lineHeight: 15 });
  for (const s of o.sub) y = c.paragraph(s, y, { size: 9.5, color: MUTE, width: descWidth, lineHeight: 13 });
  y -= 8;
  y = c.room(y, 30);
  c.rule(y);
  return y - 20;
}

/** Net, VAT and total, in the right-hand column. The grand total's amount is in the wide heading font. */
function totals(c: Canvas, y: number, rows: [string, string, boolean][]): number {
  const { regular, bold, display } = c.faces;
  for (const [k, v, strong] of rows) {
    const valueFace = strong ? display : regular;
    const valueSize = strong ? 12 : 10;
    const labelSize = strong ? 11 : 10;
    const valueW = widthOf(v, valueFace, valueSize);
    const labelLines = wrap(k, strong ? bold : regular, labelSize, COL_W - valueW - 14);
    y = c.room(y, 20 + (labelLines.length - 1) * 13);
    labelLines.forEach((l, i) => c.text(l, COL_X, y - i * 13, { face: strong ? bold : regular, size: labelSize }));
    c.text(v, RIGHT, y, { face: valueFace, size: valueSize, align: "right" });
    y -= (strong ? 20 : 16) + (labelLines.length - 1) * 13;
  }
  return y;
}

const printedText = (o: unknown, extra: string[]) => `${JSON.stringify(o)}${extra.join("")}`;

/** The invoice or credit note as an A4 PDF. `testMode` adds a "not a valid invoice" line (sandbox). */
export async function renderInvoicePdf(inv: InvoiceRow, { testMode }: { testMode: boolean }): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const faces = await embedFaces(doc, printedText(inv.details, [inv.number]));
  const credit = inv.kind === "credit_note";
  const title = credit ? "Credit note" : "Invoice";
  doc.setTitle(`${title} ${inv.number}`);
  doc.setAuthor(inv.details.issuer.name);
  doc.setLanguage("en-GB");

  const issuer = inv.details.issuer;
  const c = canvas(doc, faces, {
    footer: `${issuer.name}  ·  Registry code ${issuer.registryCode}  ·  VAT ${issuer.vatNumber}  ·  ${issuer.email}`,
    continued: `${title} ${inv.number} (continued)`,
  });
  let y = header(c, TOP, title, testMode ? "Test mode: not a valid invoice." : null);

  // Number and dates (right), issuer (left).
  const meta: [string, string][] = [
    [`${title} number`, inv.number],
    ["Date of issue", formatDate(inv.issued_at)],
  ];
  if (credit && inv.details.credits) meta.push(["Credits invoice", `${inv.details.credits.number} (${formatDate(inv.details.credits.issuedAt)})`]);
  if (!credit && inv.details.paidAt) meta.push(["Paid on", formatDate(inv.details.paidAt)]);
  const fee = inv.details.product === "cancellation_fee";
  if (fee && !credit && inv.details.dueAt) meta.push(["Payment due", formatDate(inv.details.dueAt)]);

  const yl = party(c, y, LEFT, COL_X - LEFT - 16, "From", [issuer.name, ...issuer.addressLines, `Registry code ${issuer.registryCode}`, `VAT number ${issuer.vatNumber}`, issuer.email]);
  let yr = metaRows(c, y, meta) - 10;
  const buyer = inv.details.buyer;
  yr = party(c, yr, COL_X, COL_W, "Bill to", [buyer.name, ...(buyer.vatNumber ? [`VAT number ${buyer.vatNumber}`] : []), ...(buyer.email ? [buyer.email] : [])]);
  y = Math.min(yl, yr) - 24;

  // The line: description and amount.
  y = lineItem(c, y, {
    amountHeader: "Amount",
    description: inv.details.line.description,
    amount: formatCents(inv.total_cents),
    sub: [
      inv.details.line.winningBid != null ? `Winning bid ${formatCents(inv.details.line.winningBid * 100)}` : null,
      inv.details.line.basis,
      `Car located in ${countryName(inv.details.line.carCountry)}`,
    ].filter((x): x is string => Boolean(x)),
  });

  // Totals.
  y = totals(c, y, [
    ["Amount excluding VAT", formatCents(inv.net_cents), false],
    [vatLabel(inv.vat_rate, inv.vat_country), formatCents(inv.vat_cents), false],
    [credit ? "Total credited (EUR)" : "Total (EUR)", formatCents(inv.total_cents), true],
  ]);
  y -= 14;

  // Payment.
  y = c.room(y, 40);
  c.text(credit ? (fee ? "Cancellation" : "Refund") : "Payment", LEFT, y, { face: faces.bold, size: 9, color: MUTE });
  y -= 15;
  if (fee && !credit) {
    const due = inv.details.dueAt ? formatDate(inv.details.dueAt) : "the due date";
    y = c.paragraph(
      inv.details.paidAt ? "Paid in full. Nothing is due." : `Please pay ${formatCents(inv.total_cents)} by bank transfer by ${due}, quoting invoice number ${inv.number}.`,
      y,
      { lineHeight: 14 },
    );
    if (inv.details.payTo && !inv.details.paidAt) {
      y = c.paragraph(`Account holder: ${inv.details.payTo.accountHolder}`, y, { size: 9.5, color: MUTE, lineHeight: 13 });
      y = c.paragraph(`IBAN: ${inv.details.payTo.iban}`, y, { size: 9.5, color: MUTE, lineHeight: 13 });
    }
  } else {
    y = c.paragraph(credit ? (fee ? "This invoice is cancelled. Nothing is due." : "Refunded to the buyer's card.") : "Paid in full by card. Nothing is due.", y, { lineHeight: 15 });
  }
  for (const p of inv.details.payments) {
    // Stripe's ids (pi_…, ch_…) stay in Biddr's records and the admin pages, not on the document.
    y = c.paragraph(`${p.label}: ${formatCents(p.amountCents)}`, y, { size: 9.5, color: MUTE, lineHeight: 13 });
  }
  y -= 18;

  // Notes.
  const notes = credit
    ? [`This credit note cancels invoice ${inv.details.credits?.number ?? ""} in full.`]
    : fee
      ? [
          "This fee is payable under section 5.6 of the Biddr Terms and Conditions. The amount includes VAT where it applies.",
          "Until it is paid in full, Biddr may prevent you from creating or scheduling listings, placing bids and using paid features (section 5.6).",
        ]
    : inv.details.reverseCharge
      ? [
          "Reverse charge: VAT is to be accounted for by the recipient (Article 196 of Council Directive 2006/112/EC).",
          "The amount charged is the net amount; no VAT is added.",
        ]
    : [
        "The buyer's premium includes VAT. Biddr's service is the intermediation of the car's sale.",
        "The car itself is paid directly to the seller and is not part of this invoice.",
      ];
  for (const n of notes) y = c.paragraph(n, y, { size: 9, color: MUTE, lineHeight: 12 });

  c.finish();
  return doc.save();
}

const formatDateTime = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Tallinn",
    timeZoneName: "short",
  }).format(new Date(iso));

const cardText = (c: { brand: string | null; last4: string | null }) =>
  c.last4 ? `${c.brand ? c.brand.charAt(0).toUpperCase() + c.brand.slice(1) : "Card"} •••• ${c.last4}` : null;

/**
 * A receipt (or refund receipt) as an A4 PDF: the same generator, fonts, branding,
 * company details and VAT breakdown as the invoice it settles.
 */
export async function renderReceiptPdf(r: ReceiptRow, { testMode }: { testMode: boolean }): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const faces = await embedFaces(doc, printedText({ d: r.details, c: r.charges }, [r.number]));
  const refund = r.type === "refund";
  const title = refund ? "Refund receipt" : "Receipt";
  doc.setTitle(`${title} ${r.number}`);
  doc.setAuthor(r.details.payee.name);
  doc.setLanguage("en-GB");

  const payee = r.details.payee;
  const c = canvas(doc, faces, {
    footer: `${payee.name}  ·  Registry code ${payee.registryCode}  ·  VAT ${payee.vatNumber}  ·  ${payee.email}`,
    continued: `${title} ${r.number} (continued)`,
  });
  let y = header(c, TOP, title, testMode ? "Test mode: not a valid receipt." : null);

  const meta: [string, string][] = [
    [`${title} number`, r.number],
    [refund ? "Date and time of refund" : "Date and time of payment", formatDateTime(r.issued_at)],
  ];
  if (r.details.reference.invoiceNumber) meta.push([refund ? "Invoice" : "Settles invoice", r.details.reference.invoiceNumber]);
  if (refund && r.details.refunds) meta.push(["Refers to receipt", r.details.refunds.receiptNumber]);

  const yl = party(c, y, LEFT, COL_X - LEFT - 16, refund ? "Refunded by" : "Paid to", [payee.name, ...payee.addressLines, `Registry code ${payee.registryCode}`, `VAT number ${payee.vatNumber}`, payee.email]);
  let yr = metaRows(c, y, meta) - 10;
  yr = party(c, yr, COL_X, COL_W, refund ? "Refunded to" : "Paid by", [r.details.payer.name, ...(r.details.payer.email ? [r.details.payer.email] : [])]);
  y = Math.min(yl, yr) - 20;

  // Reference: the car and the auction.
  c.text("Reference", LEFT, y, { face: faces.bold, size: 9, color: MUTE });
  y -= 15;
  const ref = [
    r.details.reference.auctionTitle,
    r.details.reference.vin ? `VIN ${r.details.reference.vin}` : null,
    r.details.reference.auctionEndedAt ? `Auction ended ${formatDate(r.details.reference.auctionEndedAt)}` : null,
  ].filter(Boolean) as string[];
  for (const l of ref) y = c.paragraph(l, y, { lineHeight: 14 });
  y -= 12;

  // The line.
  const seat = r.details.product === "premium_seat";
  const desc = refund ? `Refund of the ${seat ? "premium seat" : "buyer's premium"}: ${r.details.reference.auctionTitle}` : r.details.line.description;
  y = lineItem(c, y, {
    amountHeader: refund ? "Refunded" : "Paid",
    description: desc,
    amount: formatCents(r.amount),
    sub: [
      `${seat ? "Premium seat" : "Buyer's premium"} ${formatCents(r.details.line.premium * 100)}: ${r.details.line.basis}`,
      r.details.line.winningBid != null ? `Winning bid ${formatCents(r.details.line.winningBid * 100)}` : null,
    ].filter((x): x is string => Boolean(x)),
  });

  // VAT, as on the invoice.
  y = totals(c, y, [
    ["Amount excluding VAT", formatCents(r.net_cents), false],
    [vatLabel(r.vat_rate, r.vat_country), formatCents(r.vat_cents), false],
    [refund ? "Total refunded (EUR)" : "Total paid (EUR)", formatCents(r.amount), true],
  ]);
  y -= 12;

  // Payment details: each charge (or refund) and the card. Stripe's ids (pi_…, ch_…, re_…)
  // stay in Biddr's records and the admin pages, not on the receipt.
  y = c.room(y, 40);
  c.text(refund ? "Refund details" : "Payment details", LEFT, y, { face: faces.bold, size: 9, color: MUTE });
  y -= 15;
  for (const ch of r.charges) {
    const card = cardText(ch);
    y = c.paragraph(`${formatCents(ch.amountCents)} ${ch.label.charAt(0).toLowerCase()}${ch.label.slice(1)}${card ? `, ${card}` : ""}`, y, { lineHeight: 13 });
  }
  y -= 10;
  y = c.paragraph(refund ? "Refunded to your card. It can take 5–10 days to appear." : "Paid in full. Thank you.", y, { face: faces.bold, size: 11, lineHeight: 22 });

  const notes = refund
    ? [`This refund refers to receipt ${r.details.refunds?.receiptNumber ?? ""} and invoice ${r.details.reference.invoiceNumber ?? ""}.`]
    : [
        Number(r.vat_rate) === 0
          ? "Reverse charge: no VAT is added; VAT is to be accounted for by the recipient (Article 196 of Directive 2006/112/EC)."
          : "The buyer's premium includes VAT. The car itself is paid directly to the seller and is not part of this receipt.",
        "Questions about this payment? Write to us with the receipt number above.",
      ];
  for (const n of notes) y = c.paragraph(n, y, { size: 9, color: MUTE, lineHeight: 12 });

  c.finish();
  return doc.save();
}
