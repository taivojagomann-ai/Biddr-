/**
 * Removing markup from text we generate or read ourselves (the assistant's reference documents and the
 * how-it-works page). Done with a scan, not a regex replace: a replace can leave a new tag behind
 * ("<scr<b>ipt>" -> "<script>"), a scan cannot.
 */

/** Removes <!-- ... --> comments (an unterminated one removes the rest). */
export function stripHtmlComments(input: string): string {
  let prev = input;
  for (let n = 0; n < 50; n++) {
    const next = stripCommentsOnce(prev);
    if (next === prev) return next;
    prev = next;
  }
  // Pathological nesting: drop every angle bracket rather than risk leaving a comment opener.
  return prev.replace(/[<>]/g, "");
}

function stripCommentsOnce(input: string): string {
  let out = "";
  let i = 0;
  while (i < input.length) {
    const start = input.indexOf("<!--", i);
    if (start === -1) return out + input.slice(i);
    out += input.slice(i, start);
    const end = input.indexOf("-->", start + 4);
    if (end === -1) return out;
    i = end + 3;
  }
  return out;
}

function stripOnce(input: string): string {
  const text = stripHtmlComments(input);
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === "<" && /[A-Za-z/!]/.test(text[i + 1] ?? "")) {
      const end = text.indexOf(">", i + 1);
      if (end === -1) return out;
      i = end + 1;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/**
 * Removes every tag ("<" followed by a letter, "/" or "!", up to the next ">"), and comments. A "<" that does not
 * start a tag (as in "a < b") stays. Removing a tag can join a "<" with the text after it ("<<b>script>"), so the pass
 * repeats until nothing changes: the result contains no tag.
 */
export function stripHtmlTags(input: string): string {
  let out = input;
  for (let n = 0; n < 50; n++) {
    const next = stripOnce(out);
    if (next === out) return out;
    out = next;
  }
  // Pathological nesting: drop every angle bracket rather than risk leaving a tag.
  return out.replace(/[<>]/g, "");
}
