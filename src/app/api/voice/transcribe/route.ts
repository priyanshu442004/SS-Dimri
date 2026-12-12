import { NextResponse } from "next/server";
import { can } from "@/lib/permissions";
import { getContext, isAwaitingApproval } from "@/lib/session";
import { cleanTranscript } from "@/lib/voice-typing";

// Voice typing in the task form: the browser sends one short stretch of speech (WAV, a pause
// ends it) and gets its text back from OpenAI Whisper. The key stays on the server.

const MAX_BYTES = 3 * 1024 * 1024; // ~90 s of 16 kHz mono WAV; the browser sends ≤ 12 s.
const PER_MINUTE = 90;
const GLOSSARY = "Office task for a chartered accountant firm in India: GST, GSTR-1, GSTR-3B, TDS, ITR, ROC, MCA, PF, ESI, audit, invoice, ledger, Tally, PAN, TAN, Aadhaar, challan.";

const used = new Map<string, { count: number; resetAt: number }>();
function allowed(userId: string) {
  const now = Date.now();
  const b = used.get(userId);
  if (!b || b.resetAt < now) {
    used.set(userId, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  return ++b.count <= PER_MINUTE;
}

type Verbose = { text?: string; duration?: number; segments?: { text: string; no_speech_prob: number; avg_logprob: number; compression_ratio: number }[] };

export async function POST(request: Request) {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || isAwaitingApproval(ctx) || !can(ctx, "tasks.create")) {
    return NextResponse.json({ error: "Voice typing is not available for your account." }, { status: 403 });
  }
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return NextResponse.json({ error: "Voice typing is not set up on the server yet." }, { status: 503 });
  if (!allowed(ctx.user.id)) return NextResponse.json({ error: "Too much voice typing in one minute — wait a moment." }, { status: 429 });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "The recording did not arrive." }, { status: 400 });
  }
  const audio = form.get("audio");
  if (!(audio instanceof Blob) || audio.size < 1000) return NextResponse.json({ text: "" });
  if (audio.size > MAX_BYTES) return NextResponse.json({ error: "That piece of recording is too long." }, { status: 413 });
  const context = String(form.get("prompt") ?? "").slice(-400);

  const model = process.env.OPENAI_TRANSCRIBE_MODEL?.trim() || "whisper-1";
  const verbose = model === "whisper-1";
  // English by default: staff speak English or Hindi, and the ERP is kept in English.
  // OPENAI_TRANSCRIBE_LANGUAGE=auto lets Whisper detect the language instead.
  const language = process.env.OPENAI_TRANSCRIBE_LANGUAGE?.trim() || "en";

  const body = new FormData();
  body.append("file", new File([audio], "speech.wav", { type: audio.type || "audio/wav" }));
  body.append("model", model);
  body.append("response_format", verbose ? "verbose_json" : "json");
  body.append("temperature", "0");
  if (language !== "auto") body.append("language", language);
  body.append("prompt", `${GLOSSARY} ${context}`.slice(-800));

  let res: Response;
  try {
    res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body,
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return NextResponse.json({ error: "The speech service did not answer in time." }, { status: 504 });
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    console.error("[voice] transcription failed", res.status, detail.slice(0, 300));
    const msg = res.status === 401 ? "The speech service rejected the API key (OPENAI_API_KEY)."
      : res.status === 429 ? "The speech service is busy or out of credit — try again shortly."
      : "The speech service could not read that piece.";
    return NextResponse.json({ error: msg }, { status: 502 });
  }

  const data = (await res.json()) as Verbose;
  const seconds = data.duration ?? audio.size / 32000;
  let raw = data.text ?? "";
  if (verbose && data.segments) {
    // Drop pieces Whisper heard in silence or noise, and runaway repeats.
    raw = data.segments
      .filter((s) => !(s.no_speech_prob > 0.6 && s.avg_logprob < -0.7) && s.compression_ratio < 2.4 && s.avg_logprob > -1.5)
      .map((s) => s.text)
      .join(" ");
  }
  return NextResponse.json({ text: cleanTranscript(raw, seconds) }, { headers: { "Cache-Control": "private, no-store" } });
}
