// fresh-outline — a code outline panel for Fresh.
//
// Shows the LSP document symbols of the active file in a side panel,
// indented by hierarchy (classes, then their methods, ...). The panel follows
// the active file, refreshes on save and periodically (so symbols appear on
// their own while the language server starts), and jumps to a symbol on
// Enter or click. Press `q` in the panel to close it.
//
// Command: "Outline: Toggle" (bind it to a key, see README).

const editor = getEditor();

const PANEL_NAME = "*Outline*";
const MODE = "outline-panel";
const LSP_TIMEOUT_MS = 5000;

const widthPercent = editor.defineConfigInteger("width_percent", {
  default: 22,
  minimum: 10,
  maximum: 60,
  description: "Width of the outline panel, as a percentage of the window",
});
const refreshMs = editor.defineConfigInteger("refresh_interval_ms", {
  default: 3000,
  minimum: 500,
  maximum: 60000,
  description: "How often the outline is refreshed while the panel is open (ms)",
});

type Row = { line: number; col: number };
type Sym = { name: string; kind: number; depth: number; line: number; col: number };

let panelId: number | null = null;
let opening = false;
let token = 0;
let inFlight = false;
let timer: number | null = null;
let lastText = "";
let rowProps: (Row | null)[] = []; // panel row -> position in the source file

// The file whose outline is shown, and the split it lives in.
let srcBuffer: number | null = null;
let srcSplit: number | null = null;
let srcPath = "";
let srcLanguage = "";

// LSP SymbolKind -> [nerd font icon, plain icon, theme color]
const KIND: Record<number, [string, string, string]> = {
  2: ["󰏗", "M", "syntax.type"], // module
  3: ["󰅩", "N", "syntax.type"], // namespace
  5: ["󰠱", "C", "syntax.type"], // class
  6: ["󰆧", "m", "syntax.function"], // method
  7: ["󰜢", "p", "syntax.variable"], // property
  8: ["󰜢", "f", "syntax.variable"], // field
  9: ["󰆧", "m", "syntax.function"], // constructor
  10: ["󰕘", "E", "syntax.type"], // enum
  11: ["󰕘", "I", "syntax.type"], // interface
  12: ["󰊕", "ƒ", "syntax.function"], // function
  13: ["󰀫", "v", "syntax.variable"], // variable
  14: ["󰏿", "K", "syntax.constant"], // constant
  22: ["󰕘", "e", "syntax.constant"], // enum member
  23: ["󰙅", "S", "syntax.type"], // struct
};

function useNerdFont(): boolean {
  try {
    return !!(editor.getConfig() as any)?.editor?.nerd_font_icons;
  } catch (_e) {
    return false;
  }
}

function kindOf(k: number, nerd: boolean): [string, string] {
  const entry = KIND[k];
  if (!entry) return ["•", "ui.line_number_fg"];
  return [nerd ? entry[0] : entry[1], entry[2]];
}

function pos(r: any): { line: number; character: number } {
  return {
    line: typeof r?.line === "number" ? r.line : 0,
    character: typeof r?.character === "number" ? r.character : 0,
  };
}

function startOf(it: any): { line: number; character: number } {
  return pos(it?.selectionRange?.start ?? it?.range?.start ?? it?.location?.range?.start);
}

// Handles both DocumentSymbol (hierarchical, with children) and
// SymbolInformation (flat) responses.
function flatten(items: unknown, depth: number, out: Sym[]): void {
  if (!Array.isArray(items)) return;
  const sorted = (items as any[]).slice().sort((a, b) => startOf(a).line - startOf(b).line);
  for (const it of sorted) {
    if (!it || typeof it !== "object" || !it.name) continue;
    const start = startOf(it);
    out.push({ name: String(it.name), kind: Number(it.kind) || 0, depth, line: start.line, col: start.character });
    if (Array.isArray(it.children) && it.children.length > 0) flatten(it.children, depth + 1, out);
  }
}

function isRealFile(bufferId: number | null): boolean {
  if (bufferId === null || bufferId === panelId) return false;
  const info = editor.getBufferInfo(bufferId);
  return !!info && !info.is_virtual && !!info.path;
}

// Follow the active buffer when it is a real file; returns true if it changed.
function trackActive(): boolean {
  const id = editor.getActiveBufferId();
  if (!isRealFile(id)) return false;
  const info = editor.getBufferInfo(id)!;
  const changed = id !== srcBuffer;
  srcBuffer = id;
  srcSplit = editor.getActiveSplitId();
  srcPath = info.path;
  srcLanguage = info.language || "";
  return changed;
}

async function fetchSymbols(): Promise<Sym[] | string> {
  if (!srcPath || !srcLanguage) return editor.t("msg.no_file");
  const timedOut = Symbol("timeout");
  try {
    const res = await Promise.race([
      editor.sendLspRequest(srcLanguage, "textDocument/documentSymbol", {
        textDocument: { uri: editor.pathToFileUri(srcPath) },
      }),
      editor.delay(LSP_TIMEOUT_MS).then(() => timedOut),
    ]);
    if (res === timedOut) return editor.t("msg.lsp_timeout");
    const out: Sym[] = [];
    flatten(res, 0, out);
    return out;
  } catch (_e) {
    return editor.t("msg.no_lsp", { language: srcLanguage });
  }
}

function render(syms: Sym[] | string): void {
  if (panelId === null) return;
  const nerd = useNerdFont();
  const fileName = srcPath.split("/").pop() || "";
  const dim = { fg: "ui.line_number_fg", italic: true };
  const entries: Record<string, unknown>[] = [
    { text: ` ${fileName}\n`, style: { fg: "ui.tab_active_fg", bold: true } },
  ];
  if (typeof syms === "string") {
    entries.push({ text: `  ${syms}\n`, style: dim });
  } else if (syms.length === 0) {
    entries.push({ text: `  ${editor.t("msg.no_symbols")}\n`, style: dim });
  } else {
    for (const s of syms) {
      const [icon, color] = kindOf(s.kind, nerd);
      const indent = "  ".repeat(s.depth + 1);
      entries.push({
        text: `${indent}${icon} ${s.name}\n`,
        properties: { line: s.line, col: s.col },
        inlineOverlays: [{ start: indent.length, end: indent.length + icon.length, style: { fg: color } }],
      });
    }
  }
  const text = entries.map((e) => e.text).join("");
  if (text === lastText) return; // don't reset the panel cursor needlessly
  lastText = text;
  rowProps = entries.map((e: any) => (e.properties as Row) || null);
  editor.setVirtualBufferContent(panelId, entries);
}

registerHandler("outline_refresh", async function () {
  if (panelId === null || inFlight) return;
  inFlight = true;
  const mine = token;
  try {
    trackActive();
    const syms = await fetchSymbols();
    if (mine === token) render(syms);
  } catch (_e) {
    // a failed refresh must not take the panel down
  } finally {
    inFlight = false;
  }
});

async function openPanel(): Promise<void> {
  if (opening) return;
  opening = true;
  try {
    trackActive();
    // Adopt nothing from a previous load: close a leftover panel first.
    const existing = editor.listBuffers().find((b) => b.is_virtual && b.name === PANEL_NAME);
    if (existing) editor.closeBuffer(existing.id, true);
    const res = await editor.createVirtualBufferInSplit({
      name: PANEL_NAME,
      mode: MODE,
      readOnly: true,
      editingDisabled: true,
      direction: "vertical",
      ratio: 1 - widthPercent / 100,
      showLineNumbers: false,
      showCursors: true,
      lineWrap: false,
      entries: [{ text: " Outline\n" }],
    });
    panelId = res.bufferId;
    lastText = "";
    token++;
    await editor.flush();
    if (srcSplit !== null) editor.focusSplit(srcSplit);
  } finally {
    opening = false;
  }
  await (globalThis as any).outline_refresh();
  if (timer === null) timer = editor.setInterval(refreshMs, "outline_refresh");
}

function stopTimer(): void {
  if (timer !== null) {
    editor.clearInterval(timer);
    timer = null;
  }
}

function closePanel(): void {
  if (panelId !== null) editor.closeBuffer(panelId, true);
  panelId = null;
  token++;
  stopTimer();
}

registerHandler("outline_toggle", async function () {
  try {
    if (panelId !== null) closePanel();
    else await openPanel();
  } catch (e) {
    editor.setStatus(`Outline: ${e instanceof Error ? e.message : String(e)}`);
  }
});

function jump(props: Row | null | undefined): void {
  if (!props || typeof props.line !== "number" || srcSplit === null || !srcPath) return;
  editor.openFileInSplit(srcSplit, srcPath, props.line + 1, props.col + 1);
  editor.focusSplit(srcSplit);
}

registerHandler("outline_goto", function () {
  if (panelId === null) return;
  const at: any = editor.getTextPropertiesAtCursor(panelId);
  const props = Array.isArray(at) ? at.find((p: any) => typeof p?.line === "number") : at;
  jump(props);
});

registerHandler("outline_click", function (ev: any) {
  if (panelId === null || ev?.buffer_id !== panelId || ev.buffer_row == null) return;
  jump(rowProps[ev.buffer_row]);
});

registerHandler("outline_on_active", function () {
  if (panelId === null) return;
  if (trackActive()) {
    lastText = "";
    (globalThis as any).outline_refresh();
  }
});

registerHandler("outline_on_save", function (ev: any) {
  if (panelId !== null && ev?.buffer_id === srcBuffer) (globalThis as any).outline_refresh();
});

registerHandler("outline_on_closed", function (ev: any) {
  if (panelId !== null && ev?.buffer_id === panelId) {
    panelId = null;
    token++;
    stopTimer();
  }
});

editor.defineMode(MODE, [
  ["Return", "outline_goto"],
  ["q", "outline_toggle"],
], true);

editor.on("active_buffer_changed", "outline_on_active");
editor.on("after_file_save", "outline_on_save");
editor.on("buffer_closed", "outline_on_closed");
editor.on("mouse_click", "outline_click");

editor.registerCommand("%cmd.outline_toggle", "%cmd.outline_toggle_desc", "outline_toggle", null);
