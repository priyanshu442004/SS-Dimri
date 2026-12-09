import "server-only";
import type { AppContext } from "@/lib/session";
import type { Block, StreamEvent } from "./blocks";
import { aiConfig } from "./config";
import { streamStep, stripToolMarkup, type ChatMessage, type ToolCall } from "./deepseek";
import { buildSystemPrompt } from "./prompt";
import { FILE_TOOLS, runTool, toolSpecs, toolLabel, type ToolEnv } from "./tools";
import { FactIndex } from "./files/facts";

// One answer: model ↔ tools loop, streamed to the browser as events.

const PRESENTATION = new Set(["show_kpis", "show_chart", "show_table", "suggest_follow_up", "show_files"]);

export type HistoryMessage = { role: "user" | "assistant"; content: string; quote?: string | null; context?: string | null; reasoning?: string | null; blocks?: unknown; followUp?: string | null };
export type AgentResult = { content: string; blocks: Block[]; followUp: string | null; context: string; reasoning: string; stopped: boolean };

export function userTurnText(text: string, quote?: string | null): string {
  if (!quote) return text;
  return `SELECTED EXCERPT (the user highlighted this part of an earlier answer; the question is about it only):\n"""\n${quote}\n"""\n\nQuestion: ${text}`;
}

/** One stored data note "name(args) → result" back into a tool call and its result. */
function noteToCall(note: string, id: string): { call: ToolCall; result: string } | null {
  const m = note.match(/^([a-z_]+)\((.*?)\) → ([\s\S]*)$/);
  if (!m) return null;
  let args = m[2];
  try { JSON.parse(args); } catch { args = JSON.stringify({ summary: args }); }
  return { call: { id, type: "function", function: { name: m[1], arguments: args } }, result: m[3] };
}

/**
 * Past turns → model messages. The latest few answers are replayed as real tool calls and results
 * (the data looked up, then the cards / charts shown), never as text notes inside the answer: text
 * notes taught the model to write fake "[Data used]" lines and invent figures instead of looking.
 */
export function historyMessages(history: HistoryMessage[], thinking: boolean): ChatMessage[] {
  const recent = history.slice(-16);
  const assistantIdx = recent.map((m, i) => (m.role === "assistant" ? i : -1)).filter((i) => i >= 0);
  const keepContextFrom = assistantIdx.at(-4) ?? 0;
  const out: ChatMessage[] = [];
  recent.forEach((m, i) => {
    if (m.role === "user") { out.push({ role: "user", content: userTurnText(m.content, m.quote) }); return; }
    const reasoning = thinking ? { reasoning_content: m.reasoning ?? "" } : {};
    if (i >= keepContextFrom) {
      const replay: { call: ToolCall; result: string }[] = [];
      (m.context ?? "").split("\n").filter(Boolean).forEach((note, j) => { const r = noteToCall(note, `h${i}_${j}`); if (r) replay.push(r); });
      if (Array.isArray(m.blocks)) (m.blocks as Block[]).forEach((b, j) => {
        if (b.type === "file") {
          // A file made earlier: replayed as its call, so "change that Excel" / "make it a PDF" refers back to it.
          replay.push({ call: { id: `h${i}_b${j}`, type: "function", function: { name: b.kind === "pdf" ? "create_pdf" : "create_excel", arguments: JSON.stringify({ title: b.title, fileName: b.fileName }) } }, result: `File "${b.fileName}" was made and given to the user (${b.summary}).` });
          return;
        }
        if (b.type === "client_files") {
          // Files shown earlier: replayed with their ids, so "send that again" / "the other year too" can refer back.
          replay.push({ call: { id: `h${i}_b${j}`, type: "function", function: { name: "show_files", arguments: JSON.stringify({ fileIds: b.files.map((f) => f.fileId), title: b.title }) } }, result: `Shown to the user as download cards: ${b.files.map((f) => `${f.title} (${f.client}, fileId ${f.fileId})`).join("; ")}.` });
          return;
        }
        // A login card: its client_logins look-up is already replayed from the data notes above.
        if (b.type === "client_logins") return;
        const { type, ...args } = b;
        const name = type === "kpis" ? "show_kpis" : type === "chart" ? "show_chart" : "show_table";
        replay.push({ call: { id: `h${i}_b${j}`, type: "function", function: { name, arguments: JSON.stringify(args).slice(0, 4000) } }, result: "Shown to the user." });
      });
      if (replay.length) {
        out.push({ role: "assistant", content: null, tool_calls: replay.map((r) => r.call), ...reasoning });
        for (const r of replay) out.push({ role: "tool", tool_call_id: r.call.id, content: r.result });
      }
    }
    out.push({ role: "assistant", content: stripToolMarkup(stripNotes(m.content)) || "(answer shown as visuals)", ...reasoning });
  });
  return out;
}

/** Removes any "[Data used]" / "[Shown with this answer]" note text from an answer (and everything after it). */
export function stripNotes(text: string): string {
  const i = text.search(/\n?\s*\[(?:Data used|Shown with this answer)\]/);
  return (i < 0 ? text : text.slice(0, i)).trim();
}

function compactForContext(name: string, args: Record<string, unknown>, result: unknown): string {
  const a = JSON.stringify(args);
  const r = JSON.stringify(result);
  // Kept longer than before (25 Nov 2026) so a follow-up ("now give me this as Excel") still has the figures.
  return `${name}(${a.length > 300 ? `${a.slice(0, 300)}…` : a}) → ${r.length > 5000 ? `${r.slice(0, 5000)}…` : r}`;
}

export async function runAgent(
  ctx: AppContext,
  history: HistoryMessage[],
  question: { text: string; quote?: string | null },
  emit: (e: StreamEvent) => void,
  signal: AbortSignal,
  opts: { conversationId?: string | null } = {},
): Promise<AgentResult> {
  const cfg = aiConfig();
  const tools = toolSpecs(ctx);
  // Facts the file tools check against: data looked up earlier in this chat, and in this answer.
  const env: ToolEnv = { facts: new FactIndex(), datasets: new Map(), conversationId: opts.conversationId ?? null };
  for (const m of history) if (m.role === "assistant" && m.context) env.facts.addText(m.context);
  let datasetNo = 0;
  const messages: ChatMessage[] = [
    { role: "system", content: buildSystemPrompt(ctx) },
    ...historyMessages(history, cfg.thinking),
    { role: "user", content: userTurnText(question.text, question.quote) },
  ];
  const blocks: Block[] = [];
  let followUp: string | null = null;
  const contextNotes: string[] = [];
  let answer = "";
  let reasoning = "";

  const FINISH = "No more look-ups now: answer the question from the data you already have. If a list is long, give the total count and the names you have, and say where the full list is in the ERP (for example Team allocation → Allocation reports for clients without a team). Plain text, no tool calls.";
  for (let round = 0; round < cfg.maxToolRounds; round++) {
    const last = round === cfg.maxToolRounds - 1;
    // Out of look-up rounds: ask for the answer instead of another look-up (else the model may write one as text).
    if (last && round > 0) messages.push({ role: "user", content: FINISH });
    let stepText = "";
    const step = await streamStep(messages, {
      tools: last ? undefined : tools,
      signal,
      maxTokens: question.text.startsWith("REPORT REQUEST") ? 16000 : undefined, // the full AI Reporting report is long
      onText: (t) => { stepText += t; emit({ type: "text", text: t }); },
      onReasoning: (t) => emit({ type: "reasoning", text: t }),
    });
    reasoning = step.reasoning;
    if (!step.toolCalls.length) { answer += step.content; break; }
    // Text written in a step that still looks data up is narration ("Let me check…"), not the answer: drop it.
    const looksUp = step.toolCalls.some((c) => !PRESENTATION.has(c.function.name));
    if (!looksUp) answer += step.content;
    else if (stepText.trim()) emit({ type: "text_set", text: answer });

    messages.push({ role: "assistant", content: step.content || null, tool_calls: step.toolCalls, ...(cfg.thinking ? { reasoning_content: step.reasoning } : {}) });
    const onlyPresentation = step.toolCalls.every((c) => PRESENTATION.has(c.function.name));

    // Run every call of this step in parallel.
    const outcomes = await Promise.all(
      step.toolCalls.map(async (call) => {
        let args: Record<string, unknown> = {};
        try {
          const parsed: unknown = JSON.parse(call.function.arguments || "{}");
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
        } catch {
          return { call, args, outcome: { label: toolLabel(call.function.name, {}), failed: true, result: { error: "Arguments were not valid JSON. Send valid JSON." } } };
        }
        const quiet = PRESENTATION.has(call.function.name);
        if (!quiet) emit({ type: "tool", id: call.id, name: call.function.name, label: toolLabel(call.function.name, args), state: "running" });
        const outcome = await runTool(ctx, call.function.name, args, env);
        // A data result becomes a data set the file tools can copy from, and facts they check against.
        if (!outcome.failed && !PRESENTATION.has(call.function.name) && !FILE_TOOLS.has(call.function.name)) {
          env.facts.addJson(outcome.result);
          if (outcome.result && typeof outcome.result === "object" && !Array.isArray(outcome.result)) {
            const id = `d${++datasetNo}`;
            env.datasets.set(id, outcome.result);
            outcome.result = { _dataset: id, ...(outcome.result as Record<string, unknown>) };
          }
        }
        if (!quiet) emit({ type: "tool", id: call.id, name: call.function.name, label: outcome.label, state: outcome.failed ? "error" : "done" });
        return { call, args, outcome };
      }),
    );

    let presentationFailed = false;
    for (const { call, args, outcome } of outcomes) {
      if (outcome.block) { blocks.push(outcome.block); emit({ type: "block", block: outcome.block }); }
      if (outcome.followUp) { followUp = outcome.followUp; emit({ type: "followup", text: outcome.followUp }); }
      if (outcome.failed && PRESENTATION.has(call.function.name)) presentationFailed = true;
      if (!PRESENTATION.has(call.function.name) && !FILE_TOOLS.has(call.function.name) && !outcome.failed) {
        // Data set ids live for one answer only: kept out of the history so a follow-up looks the data up again.
        const { _dataset: _d, ...kept } = (outcome.result && typeof outcome.result === "object" && !Array.isArray(outcome.result) ? outcome.result : { result: outcome.result }) as Record<string, unknown>;
        contextNotes.push(compactForContext(call.function.name, args, kept));
      }
      const content = JSON.stringify(outcome.result);
      messages.push({ role: "tool", tool_call_id: call.id, content: content.length > 60_000 ? `${content.slice(0, 60_000)}…(cut)` : content });
    }

    // Answer text already written alongside the visuals: done, no extra round trip.
    if (onlyPresentation && stepText.trim() && !presentationFailed) break;
    if (signal.aborted) break;
    if (stepText.trim() && !looksUp) { emit({ type: "text", text: "\n\n" }); answer += "\n\n"; }
  }

  // The AI Reporting report: if the model left notes instead of the write-up, ask once more for the text only.
  if (question.text.startsWith("REPORT REQUEST") && !signal.aborted && !/##\s*360/.test(answer)) {
    emit({ type: "text_set", text: "" });
    messages.push({ role: "user", content: "Now write ONLY the final report text in markdown, starting with \"## 360° health check\" (6 one-line bullets: Financial, Client mix, Delivery, Client data flow, People, Team economics), then \"## People insights\" (3–5 bullets) and \"## Key risks & recommended actions\" (4–6 bullets: risk with its number + concrete action). Use the figures already shown. No notes, no working, no preamble." });
    const step = await streamStep(messages, { signal, maxTokens: 6000, onText: (t) => emit({ type: "text", text: t }) });
    answer = step.content;
  }

  let cleaned = stripNarration(stripNotes(stripToolMarkup(answer)));
  // Never an empty bubble: one more pass, without tools, to answer from what was found.
  if (!cleaned && !blocks.length && !signal.aborted && contextNotes.length) {
    try {
      messages.push({ role: "user", content: FINISH });
      const step = await streamStep(messages, { signal, onText: (t) => emit({ type: "text", text: t }) });
      cleaned = stripNarration(stripToolMarkup(step.content)).trim();
    } catch (e) {
      console.error("AI: final answer pass failed", e instanceof Error ? e.message : e);
    }
  }
  if (!cleaned && !blocks.length && !signal.aborted) cleaned = "I could not finish looking this up. Please ask again, or ask in a narrower way (for example one client, one month).";
  if (cleaned !== answer.trim()) emit({ type: "text_set", text: cleaned });
  return {
    content: cleaned,
    blocks,
    followUp,
    context: contextNotes.join("\n").slice(0, 20000),
    reasoning: cfg.thinking ? reasoning : "",
    stopped: signal.aborted,
  };
}

/** A 3–6 word title for a new chat, made from the first question (runs alongside the answer). */
export function titleMessages(question: string, quote?: string | null): ChatMessage[] {
  const q = quote?.trim();
  return [
    {
      role: "system",
      content:
        "Write a 2–6 word title for a chat that starts with the user's question. Title case, no quotes, no trailing punctuation. Reply with the title only. " +
        "When the user quotes something they selected (a dashboard figure, report line, chart or table), name the chat after what the question is about in that selection, e.g. \"Overdue Tasks Breakdown\" or \"Monthly Revenue Trend\". " +
        "Only if there is no quoted selection and the message is just a greeting, thanks or small talk with no real question, reply exactly: New chat",
    },
    { role: "user", content: q ? `Selected: """${q.slice(0, 600)}"""\nQuestion: ${question.slice(0, 400)}` : question.slice(0, 500) },
  ];
}

/** A plain title from the question (and quoted selection) when the model gives none. */
export function fallbackTitle(question: string, quote?: string | null): string {
  const clean = (s: string) => s.replace(/\s+/g, " ").replace(/^["'\s]+|["'.,:;\s]+$/g, "").trim();
  const q = clean(question);
  const sel = clean(quote ?? "");
  // A short question about a selection ("explain this") reads better as the selection itself.
  const base = sel && q.split(" ").length <= 4 ? sel : q || sel;
  if (!base) return "New chat";
  const words = base.split(" ").slice(0, 7).join(" ");
  const t = words.length > 60 ? `${words.slice(0, 57).trimEnd()}…` : words;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Drops opening process lines the model sometimes writes ("I have what I need. Let me compare…"). */
export function stripNarration(text: string): string {
  let t = text.trim();
  // A short opening sentence about the process: "I have all October rows.", "Let me aggregate…", "Now I'll compare…".
  const opener = /^(?:(?:ok(?:ay)?|alright|great|now|so),?\s+)?(?:i(?:'ve| have) (?:got |now )?(?:what i need|all |the |everything)[^.\n]{0,60}|[^.\n]{0,40}\blet me (?!know)[^.\n]*|i(?:'ll| will) (?:now )?(?:check|look|compare|verify|calculate|pull|fetch|aggregate|sum|add)[^.\n]*|now i(?:'ll| will)? [^.\n]*)[.:!…]+\s*/i;
  for (let i = 0; i < 3; i++) {
    const m = t.match(opener);
    if (!m || m[0].length === t.length) break;
    t = t.slice(m[0].length).trimStart();
  }
  return t;
}
