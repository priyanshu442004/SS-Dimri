"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { clsx } from "clsx";
import { Loader2, Mic, X } from "lucide-react";
import { toast } from "@/components/toaster";
import { insertSpoken, promptContext } from "@/lib/voice-typing";

// Voice typing: a mic inside a text field. Press it, speak, and the words appear in the
// field while you talk — each stretch of speech is sent to Whisper as soon as you pause
// (or every ~10 s if you never pause), and typed in order at the caret. Press × to stop;
// the last words are still added. One field listens at a time.

const RATE = 16_000;
const FRAME_MS = (2048 / 48_000) * 1000; // ≈ 43 ms per audio callback at 48 kHz (recomputed from the real rate)
const PAUSE_MS = 650; // a pause this long ends a stretch and sends it
const MAX_STRETCH_MS = 10_000; // never wait longer than this before sending (cut at the quietest spot)
const MIN_SPEECH_MS = 250; // shorter blips (a click, a cough) are not sent
const PREROLL_MS = 350; // keep the start of the first word
const IDLE_STOP_MS = 45_000; // stop listening after this long without speech
const MAX_SESSION_MS = 10 * 60_000;

type Phase = "idle" | "starting" | "listening" | "finishing";
type Target = HTMLInputElement | HTMLTextAreaElement;

// ---------------------------------------------------------------- one listening session

type Hooks = { target: () => Target | null; onLevel: (v: number) => void; onPending: (n: number) => void; onEnd: (reason?: string) => void };

class Session {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private frameMs = FRAME_MS;
  private pos = 0; // resampler position
  private floor = 0.004; // background noise level, learnt while quiet
  private preroll: { pcm: Float32Array; rms: number }[] = [];
  private stretch: { pcm: Float32Array; rms: number }[] | null = null;
  private loud = 0;
  private speechMs = 0;
  private silentMs = 0;
  private lastSpeech = Date.now();
  private startedAt = Date.now();
  private seq = 0;
  private applied = 0;
  private results = new Map<number, string | null>();
  private inflight = new Set<Promise<void>>();
  private anchor = -1; // caret where the next words go
  private lastValue: string | null = null;
  private failedOnce = false;
  private cancelled = false;
  closed = false;

  constructor(private hooks: Hooks) {}

  async start() {
    const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    if (!md?.getUserMedia || typeof window.AudioContext === "undefined" || !window.isSecureContext) {
      throw new Error("Voice typing needs a current browser (Chrome, Edge, Safari or Firefox) on the secure site.");
    }
    try {
      this.stream = await md.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (e) {
      const name = (e as DOMException)?.name;
      if (name === "NotAllowedError" || name === "SecurityError") throw new Error("Microphone access is blocked. Click the lock icon in the address bar, allow the microphone for this site, then press the mic again.");
      if (name === "NotFoundError" || name === "OverconstrainedError") throw new Error("No microphone found. Connect a microphone or headset and try again.");
      if (name === "NotReadableError" || name === "AbortError") throw new Error("The microphone is in use by another app or tab. Close that, then try again.");
      throw new Error("Could not start the microphone.");
    }
    if (this.closed) return this.release();
    const ctx = new AudioContext();
    this.ctx = ctx;
    if (ctx.state === "suspended") await ctx.resume().catch(() => {});
    this.frameMs = (2048 / ctx.sampleRate) * 1000;
    this.source = ctx.createMediaStreamSource(this.stream);
    this.node = ctx.createScriptProcessor(2048, 1, 1);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    this.node.onaudioprocess = (ev) => this.frame(ev.inputBuffer.getChannelData(0), ctx.sampleRate);
    this.source.connect(this.node);
    this.node.connect(mute);
    mute.connect(ctx.destination);
    // The mic was unplugged or the browser took it away.
    this.stream.getAudioTracks()[0]?.addEventListener("ended", () => void this.stop("The microphone was disconnected."));
    this.startedAt = this.lastSpeech = Date.now();
  }

  /** Box-filter resample to 16 kHz (good enough for speech, cheap enough for every frame). */
  private resample(input: Float32Array, rate: number) {
    const ratio = rate / RATE;
    const out: number[] = [];
    let p = this.pos;
    while (p < input.length) {
      const from = Math.floor(p);
      const to = Math.min(input.length, Math.max(from + 1, Math.floor(p + ratio)));
      let sum = 0;
      for (let i = from; i < to; i++) sum += input[i];
      out.push(sum / (to - from));
      p += ratio;
    }
    this.pos = p - input.length;
    return Float32Array.from(out);
  }

  private frame(raw: Float32Array, rate: number) {
    if (this.closed) return;
    const pcm = this.resample(raw, rate);
    let sq = 0;
    for (const s of pcm) sq += s * s;
    const rms = Math.sqrt(sq / Math.max(1, pcm.length));
    const threshold = Math.max(0.012, this.floor * 2.8 + 0.004);
    const speech = rms > threshold;
    this.hooks.onLevel(Math.min(1, rms / Math.max(threshold * 4, 0.05)));
    const now = Date.now();

    if (!this.stretch) {
      if (!speech) this.floor = Math.max(0.001, this.floor * 0.96 + rms * 0.04);
      this.preroll.push({ pcm, rms });
      while (this.preroll.length * this.frameMs > PREROLL_MS) this.preroll.shift();
      this.loud = speech ? this.loud + 1 : 0;
      if (this.loud >= 2) {
        this.stretch = [...this.preroll];
        this.preroll = [];
        this.speechMs = this.loud * this.frameMs;
        this.silentMs = 0;
        this.lastSpeech = now;
      } else if (now - this.lastSpeech > IDLE_STOP_MS) {
        void this.stop("Stopped listening — nothing was said for a while.");
      }
    } else {
      this.stretch.push({ pcm, rms });
      if (speech) {
        this.speechMs += this.frameMs;
        this.silentMs = 0;
        this.lastSpeech = now;
      } else {
        this.silentMs += this.frameMs;
      }
      if (this.silentMs >= PAUSE_MS) {
        this.flush();
      } else if (this.stretch.length * this.frameMs >= MAX_STRETCH_MS) {
        // Still talking: send what we have, cut at the quietest moment of the last 2.5 s.
        const look = Math.round(2500 / this.frameMs);
        let cut = this.stretch.length - 1;
        for (let i = this.stretch.length - look; i < this.stretch.length; i++) if (this.stretch[i].rms < this.stretch[cut].rms) cut = i;
        const rest = this.stretch.slice(cut + 1);
        this.stretch = this.stretch.slice(0, cut + 1);
        this.flush();
        this.stretch = rest;
        this.speechMs = rest.length * this.frameMs;
        this.silentMs = 0;
      }
    }
    if (now - this.startedAt > MAX_SESSION_MS) void this.stop("Stopped listening after 10 minutes. Press the mic to go on.");
  }

  /** Sends the current stretch (if it held real speech) and starts listening for the next one. */
  private flush() {
    const frames = this.stretch;
    this.stretch = null;
    this.loud = 0;
    if (!frames || this.speechMs < MIN_SPEECH_MS) return;
    // Keep ~200 ms of the trailing pause, drop the rest.
    const keep = Math.max(1, frames.length - Math.max(0, Math.round((this.silentMs - 200) / this.frameMs)));
    const wav = encodeWav(frames.slice(0, keep).map((f) => f.pcm));
    const n = ++this.seq;
    this.hooks.onPending(this.seq - this.applied);
    const job: Promise<void> = this.send(wav).then(
      (text) => {
        this.results.set(n, text);
      },
      (err: Error) => {
        this.results.set(n, null);
        if (!this.failedOnce) toast(err.message || "A part of what you said could not be typed.", "error");
        this.failedOnce = true;
      },
    ).finally(() => {
      this.inflight.delete(job);
      this.drain();
    });
    this.inflight.add(job);
  }

  private async send(wav: Blob, attempt = 0): Promise<string> {
    const t = this.hooks.target();
    const body = new FormData();
    body.append("audio", wav, "speech.wav");
    if (t) body.append("prompt", promptContext(t.value, this.caret(t)));
    let res: Response;
    try {
      res = await fetch("/api/voice/transcribe", { method: "POST", body, credentials: "same-origin" });
    } catch {
      if (attempt < 1) return this.send(wav, attempt + 1);
      throw new Error("No connection — some of what you said could not be typed. Check the internet and speak again.");
    }
    const data = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
    if (!res.ok) {
      if (attempt < 1 && (res.status === 502 || res.status === 504)) return this.send(wav, attempt + 1);
      if (res.status === 401 || res.status === 403 || res.status === 503) void this.stop();
      throw new Error(data.error || "Voice typing failed for a part of what you said.");
    }
    return data.text ?? "";
  }

  private caret(t: Target) {
    if (this.lastValue !== null && t.value === this.lastValue && this.anchor >= 0) return this.anchor;
    // First words, or the person edited the field meanwhile: go where their caret is (or the end).
    const focused = typeof document !== "undefined" && document.activeElement === t;
    return focused && t.selectionEnd != null ? t.selectionEnd : t.value.length;
  }

  /** Types finished pieces into the field strictly in the order they were spoken. */
  private drain() {
    if (this.cancelled) return;
    while (this.results.has(this.applied + 1)) {
      const text = this.results.get(this.applied + 1);
      this.results.delete(++this.applied);
      const t = this.hooks.target();
      if (text && t && t.isConnected) {
        const at = this.caret(t);
        const max = t.maxLength > 0 ? t.maxLength : undefined;
        const r = insertSpoken(t.value, at, text, { multiline: t instanceof HTMLTextAreaElement, maxLength: max });
        if (r.value !== t.value) {
          setNativeValue(t, r.value);
          this.anchor = r.caret;
          this.lastValue = t.value;
          if (document.activeElement === t) t.setSelectionRange(r.caret, r.caret);
          if (t instanceof HTMLTextAreaElement) t.scrollTop = t.scrollHeight;
        }
      }
    }
    this.hooks.onPending(this.seq - this.applied);
  }

  /** Stops the mic, sends what was said last, waits until every piece is typed. */
  async stop(reason?: string) {
    if (this.closed) return;
    if (this.stretch && this.speechMs >= MIN_SPEECH_MS) {
      this.silentMs = 0;
      this.flush();
    }
    this.closed = true;
    this.release();
    this.hooks.onEnd(reason);
    while (this.inflight.size) await Promise.allSettled([...this.inflight]);
  }

  /** Drops everything at once (form cleared, page left). */
  cancel() {
    this.cancelled = true;
    this.closed = true;
    this.results.clear();
    this.seq = this.applied;
    this.release();
  }

  get busy() {
    return !this.closed || this.inflight.size > 0;
  }

  private release() {
    if (this.node) this.node.onaudioprocess = null;
    this.source?.disconnect();
    this.node?.disconnect();
    this.stream?.getTracks().forEach((tr) => tr.stop());
    void this.ctx?.close().catch(() => {});
    this.node = null;
    this.source = null;
    this.stream = null;
    this.ctx = null;
  }
}

function encodeWav(chunks: Float32Array[]) {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const buf = new ArrayBuffer(44 + total * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + total * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, total * 2, true);
  let o = 44;
  for (const c of chunks) {
    for (const s of c) {
      const x = Math.max(-1, Math.min(1, s));
      v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([buf], { type: "audio/wav" });
}

/** Sets a field's value so React (controlled or not) sees it as typed. */
function setNativeValue(el: Target, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

// ---------------------------------------------------------------- one listener at a time

const sessions = new Set<Session>();
let current: { session: Session; stop: () => Promise<void> } | null = null;

/** True while any field is listening or still typing its last words. */
export function dictationBusy() {
  return [...sessions].some((s) => s.busy);
}

/** Stops every field's voice typing and waits until all spoken words are in. */
export async function finishDictation() {
  await Promise.all([...sessions].map((s) => s.stop()));
}

// ---------------------------------------------------------------- the field + mic button

const noSubscribe = () => () => {};
const canListen = () => !!navigator.mediaDevices?.getUserMedia && typeof window.AudioContext !== "undefined" && window.isSecureContext;

/**
 * Wraps one input or textarea and puts the mic inside it, on the right. `children`
 * receives the extra classes the field needs (room for the button, the listening ring).
 */
export function VoiceTypingField({ label, multiline = false, children }: { label: string; multiline?: boolean; children: (cls: string) => ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const session = useRef<Session | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [pending, setPending] = useState(0);
  const supported = useSyncExternalStore(noSubscribe, canListen, () => true);
  const bars = useRef<HTMLSpanElement>(null);
  const placeholder = useRef<string | null>(null);

  const target = useCallback(() => box.current?.querySelector<Target>("input, textarea") ?? null, []);

  const restorePlaceholder = useCallback(() => {
    const t = target();
    if (t && placeholder.current !== null) t.placeholder = placeholder.current;
    placeholder.current = null;
  }, [target]);

  const stop = useCallback(async () => {
    const s = session.current;
    if (!s) return;
    await s.stop();
  }, []);

  const start = useCallback(async () => {
    if (current) await current.stop(); // another field was listening: finish it first
    const t = target();
    if (!t) return;
    setPhase("starting");
    const s = new Session({
      target,
      onLevel: (v) => {
        const el = bars.current;
        if (el) el.style.setProperty("--lvl", String(Math.round(v * 100) / 100));
      },
      onPending: (n) => setPending(n),
      onEnd: (reason) => {
        if (current?.session === s) current = null;
        restorePlaceholder();
        if (reason) toast(reason, "info");
        setPhase((p) => (p === "idle" ? p : "finishing"));
      },
    });
    session.current = s;
    sessions.add(s);
    current = { session: s, stop: () => s.stop() };
    try {
      await s.start();
    } catch (e) {
      sessions.delete(s);
      if (current?.session === s) current = null;
      session.current = null;
      setPhase("idle");
      toast((e as Error).message, "error");
      return;
    }
    if (s.closed) return;
    setPhase("listening");
    if (!t.value) {
      placeholder.current = t.placeholder;
      t.placeholder = "Listening… speak now";
    }
    // Keep the caret in the field so the person can see where words go, and can type too.
    if (document.activeElement !== t) {
      t.focus({ preventScroll: true });
      const end = t.value.length;
      t.setSelectionRange(end, end);
    }
  }, [target, restorePlaceholder]);

  // "finishing" → "idle" once the last words are typed.
  useEffect(() => {
    if (phase !== "finishing") return;
    const s = session.current;
    let live = true;
    const done = () => {
      if (!live) return;
      if (s) sessions.delete(s);
      if (session.current === s) session.current = null;
      setPending(0);
      setPhase("idle");
    };
    if (!s) return done();
    const poll = setInterval(() => !s.busy && done(), 120);
    return () => {
      live = false;
      clearInterval(poll);
    };
  }, [phase]);

  // Escape stops; leaving the page, hiding the tab or clearing the form stops as well.
  useEffect(() => {
    const t = target();
    const form = t?.closest("form");
    const onKey = (e: Event) => {
      if ((e as KeyboardEvent).key === "Escape" && session.current && !session.current.closed) {
        e.preventDefault();
        void stop();
      }
    };
    const onReset = () => {
      session.current?.cancel();
      restorePlaceholder();
      setPending(0);
      setPhase("idle");
    };
    const onHide = () => document.visibilityState === "hidden" && void stop();
    t?.addEventListener("keydown", onKey);
    form?.addEventListener("reset", onReset);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      t?.removeEventListener("keydown", onKey);
      form?.removeEventListener("reset", onReset);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [target, stop, restorePlaceholder]);

  useEffect(
    () => () => {
      const s = session.current;
      if (s) {
        s.cancel();
        sessions.delete(s);
        if (current?.session === s) current = null;
      }
    },
    [],
  );

  const listening = phase === "listening" || phase === "starting";
  const fieldCls = clsx(
    listening ? "pr-24" : "pr-11",
    phase === "listening" && "!border-rose-400 ring-4 ring-rose-100",
  );

  return (
    <div ref={box} className="relative">
      {children(fieldCls)}
      {supported && (
        <div className={clsx("absolute right-1.5 flex items-center gap-1", multiline ? "top-1.5" : "inset-y-0")}>
          {phase === "listening" && (
            <span className="flex items-center gap-1.5 rounded-full bg-rose-50 px-2 py-1 text-rose-600" aria-hidden>
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-rose-400 opacity-75" />
                <span className="relative inline-flex size-2 rounded-full bg-rose-500" />
              </span>
              <span ref={bars} className="flex h-3.5 items-end gap-[2px]" style={{ ["--lvl" as string]: "0" }}>
                {[0.55, 1, 0.75].map((k, i) => (
                  <span
                    key={i}
                    className="w-[3px] rounded-full bg-rose-500 transition-[height] duration-75"
                    style={{ height: `calc(3px + ${k} * var(--lvl) * 11px)` }}
                  />
                ))}
              </span>
              {pending > 0 && <Loader2 className="size-3 animate-spin" />}
            </span>
          )}
          {phase === "idle" && (
            <button
              type="button"
              onClick={() => void start()}
              title={`Voice typing — speak to fill “${label}”`}
              aria-label={`Start voice typing for ${label}`}
              className="grid size-8 place-items-center rounded-full text-muted transition-colors hover:bg-subtle hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-marigold-soft active:scale-90"
            >
              <Mic className="size-4" aria-hidden />
            </button>
          )}
          {listening && (
            <button
              type="button"
              onClick={() => void stop()}
              disabled={phase === "starting"}
              title="Stop voice typing (Esc)"
              aria-label={`Stop voice typing for ${label}`}
              className="grid size-8 place-items-center rounded-full bg-rose-500 text-white shadow-sm transition-colors hover:bg-rose-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 active:scale-90 disabled:opacity-70"
            >
              {phase === "starting" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <X className="size-4" aria-hidden />}
            </button>
          )}
          {phase === "finishing" && (
            <span title="Adding your last words…" className="grid size-8 place-items-center rounded-full text-muted">
              <Loader2 className="size-4 animate-spin" aria-hidden />
            </span>
          )}
        </div>
      )}
      <span className="sr-only" aria-live="polite">
        {phase === "listening" ? `Listening for ${label}. Speak now; press Escape to stop.` : phase === "finishing" ? "Adding your last words." : ""}
      </span>
    </div>
  );
}
