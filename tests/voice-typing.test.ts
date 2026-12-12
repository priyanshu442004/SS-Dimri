import { describe, expect, it } from "vitest";
import { cleanTranscript, insertSpoken, promptContext } from "@/lib/voice-typing";

describe("voice typing: joining spoken pieces", () => {
  it("fills an empty field with a capitalised piece", () => {
    expect(insertSpoken("", 0, "file GSTR-3B for September.")).toEqual({ value: "File GSTR-3B for September.", caret: 27 });
  });

  it("adds a space between pieces and keeps a new sentence capitalised", () => {
    const r = insertSpoken("File GSTR-3B.", 13, "Then send the challan.");
    expect(r.value).toBe("File GSTR-3B. Then send the challan.");
    expect(r.caret).toBe(r.value.length);
  });

  it("continues mid-sentence in lower case", () => {
    expect(insertSpoken("Call the client about", 21, "The pending invoices.").value).toBe("Call the client about the pending invoices.");
  });

  it("keeps 'I' capitalised mid-sentence", () => {
    expect(insertSpoken("Tomorrow", 8, "I will file it.").value).toBe("Tomorrow I will file it.");
  });

  it("drops a pause full stop when the next piece carries on in lower case", () => {
    expect(insertSpoken("File the GST return.", 20, "for September.").value).toBe("File the GST return for September.");
  });

  it("inserts at the caret with spaces on both sides", () => {
    const r = insertSpoken("Send to the client", 7, "Ramesh and");
    expect(r.value).toBe("Send to Ramesh and the client");
    expect(r.caret).toBe("Send to Ramesh and".length);
  });

  it("keeps single-line fields on one line and respects maxLength", () => {
    expect(insertSpoken("", 0, "one\ntwo").value).toBe("One two");
    expect(insertSpoken("", 0, "one\ntwo", { multiline: true }).value).toBe("One\ntwo");
    expect(insertSpoken("abc", 3, "defghij", { maxLength: 6 }).value).toBe("abc de");
    expect(insertSpoken("abcdef", 6, "more", { maxLength: 6 }).value).toBe("abcdef");
  });

  it("gives Whisper the text before the caret", () => {
    expect(promptContext("hello world", 5)).toBe("hello");
    expect(promptContext("x".repeat(500), 500, 400)).toHaveLength(400);
  });
});

describe("voice typing: cleaning Whisper output", () => {
  it("drops silence inventions and sound tags", () => {
    expect(cleanTranscript("Thank you.", 1)).toBe("");
    expect(cleanTranscript(" you", 0.6)).toBe("");
    expect(cleanTranscript("Thanks for watching!", 4)).toBe("");
    expect(cleanTranscript("[Music]", 3)).toBe("");
    expect(cleanTranscript("...", 1)).toBe("");
  });

  it("keeps real speech", () => {
    expect(cleanTranscript("  Prepare the  TDS return. ", 3)).toBe("Prepare the TDS return.");
    expect(cleanTranscript("Thank you.", 4)).toBe("Thank you.");
  });
});
