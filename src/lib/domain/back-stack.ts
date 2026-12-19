// The pages visited in this tab, for the one-step Back button (client, 18 Dec 2026, S.No. 203–204).

const MAX = 40;

/** What makes a step: the page and its tab. A filter change on the same tab is not a step, it replaces the last one. */
const TAB_KEYS = ["tab", "view", "scope", "asset", "open"];
function stepKey(url: string) {
  const [path, query = ""] = url.split("?");
  const p = new URLSearchParams(query);
  return [path, ...TAB_KEYS.map((k) => p.get(k) ?? "")].join("|");
}
/** Forms to fill once: after saving, Back should not open them again. */
const isForm = (url: string) => /\/(new|edit)$/.test(url.split("?")[0]);

/** The stack after opening `url`. Going back to the page before shortens it. */
export function visit(stack: readonly string[], url: string): string[] {
  const top = stack[stack.length - 1];
  if (top === url) return [...stack];
  if (stack[stack.length - 2] === url) return stack.slice(0, -1);
  if (top && (stepKey(top) === stepKey(url) || isForm(top))) return visit(stack.slice(0, -1), url);
  return [...stack, url].slice(-MAX);
}

/** Where Back goes: the page before, with its filters; opened directly, the page above it in the menu. */
export function backTarget(stack: readonly string[], url: string, parent: string): string {
  const here = visit(stack, url);
  return here[here.length - 2] ?? parent;
}
