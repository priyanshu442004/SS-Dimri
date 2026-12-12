// Pure helpers for voice typing (the mic inside task-form fields). No DOM, no network:
// unit-tested in voice-typing.test.ts.

/** Whisper's well-known inventions on silence or noise: never typed into a field. */
const JUNK = new Set([
  "you", "thank you", "thanks", "thank you very much", "thanks for watching", "thank you for watching",
  "please subscribe", "subscribe", "like and subscribe", "bye", "okay", "hmm", "uh", "um", "so",
  "subtitles by the amara.org community", "transcribed by",
]);

/** Common words that, at the start of a mid-sentence stretch, only carry the sentence on. */
const CONTINUATION = new Set(
  "The A An And Or But So Then Also To For Of With On In At By From Into About After Before Till Until Is Are Was Were Be Will Would Should Can Could Has Have Had This That These Those It Its We He She They Them His Her Their Our My Your Please Which Who When Where If As Not No All Each Every Any Some More Less Than".split(" "),
);

/** Text Whisper returned for one stretch of speech, cleaned; "" when it is noise or an invented filler. */
export function cleanTranscript(raw: string, seconds: number) {
  let text = raw.replace(/\s+/g, " ").trim();
  // Bracketed sound tags: [Music], (coughs), *laughs*.
  text = text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, " ").replace(/\s+/g, " ").trim();
  const bare = text.toLowerCase().replace(/[^a-z0-9 .]/g, "").replace(/[.\s]+$/g, "").trim();
  if (!bare || /^[.\s]*$/.test(bare)) return "";
  // A filler phrase on its own is kept only when it was clearly spoken at length.
  if (JUNK.has(bare) && seconds < 2.5) return "";
  if (/thanks? (you )?for watching|subscribe to|amara\.org/.test(bare)) return "";
  return text;
}

/**
 * Puts a spoken piece into a field's text at `at` (a caret position) with sensible spacing
 * and capitals. Returns the new value and where the caret should go next.
 */
export function insertSpoken(value: string, at: number, spoken: string, opts: { multiline?: boolean; maxLength?: number } = {}) {
  const pos = Math.max(0, Math.min(at, value.length));
  const before = value.slice(0, pos);
  const after = value.slice(pos);
  let piece = spoken.trim();
  if (!opts.multiline) piece = piece.replace(/\s*\n+\s*/g, " ");
  if (!piece) return { value, caret: pos };

  let head = before;
  const tail = before.replace(/[ \t]+$/, "");
  // A full stop Whisper put at a pause, when the next stretch carries on in lower case, was only
  // the pause: "the GST return. for September" → "the GST return for September".
  if (/[a-z0-9]\.$/.test(tail) && /^[a-z]/.test(piece) && !/\b(?:etc|e\.g|i\.e|no|rs|mr|mrs|dr)\.$/i.test(tail)) {
    head = tail.slice(0, -1);
  } else if (tail === "" || /[.!?:\n]$/.test(tail)) {
    piece = piece[0].toUpperCase() + piece.slice(1);
  } else if (CONTINUATION.has(piece.split(/[\s,.!?]/)[0])) {
    // Whisper capitalises every new stretch; mid-sentence a common word is a continuation.
    // Names ("Ramesh", "Tally") keep their capital.
    piece = piece[0].toLowerCase() + piece.slice(1);
  }

  const sep = head === "" || /[\s(\[{"'“‘]$/.test(head) ? "" : " ";
  const trailing = after === "" || /^[\s.,;:!?)\]}"'”’]/.test(after) ? "" : " ";
  let inserted = sep + piece + trailing;
  if (opts.maxLength && opts.maxLength > 0) {
    const room = opts.maxLength - head.length - after.length;
    if (room <= 0) return { value, caret: pos };
    inserted = inserted.slice(0, room);
  }
  const next = head + inserted + after;
  return { value: next, caret: head.length + inserted.length - trailing.length };
}

/** The text just before the caret, to give Whisper context (spelling, punctuation style). */
export function promptContext(value: string, at: number, max = 400) {
  return value.slice(0, Math.max(0, Math.min(at, value.length))).slice(-max);
}
