// fresh-outline — a code outline for Fresh, in the sidebar.
//
// Shows the LSP document symbols of the active file as a collapsible tree in
// a section of the sidebar, under the file explorer (like Zed's or VS Code's
// outline). The tree follows the active file and the cursor, refreshes after
// edits and saves, and jumps to a symbol on click or Enter.
//
// Command: "Outline: Toggle" (bind it to a key, see README).

const editor = getEditor();

const PANEL_ID = 1;
const TREE_KEY = "outline";
const LSP_TIMEOUT_MS = 5000;
const RESCAN_DEBOUNCE_MS = 800;
const RETRY_MS = 2000;
const MAX_RETRIES = 15; // ~30s for a language server to come up

editor.defineConfigInteger("rows", {
  default: 15,
  minimum: 3,
  maximum: 200,
  description: "Rows the outline section asks for in the sidebar. Dragging its divider overrides it.",
});
editor.defineConfigBoolean("follow_cursor", {
  default: true,
  description: "Highlight the symbol that contains the cursor.",
});

interface Settings {
  rows?: number;
  follow_cursor?: boolean;
}
function settings(): Settings {
  return (editor.getPluginConfig() ?? {}) as Settings;
}
function requestedRows(): number {
  const r = settings().rows;
  return typeof r === "number" && r >= 3 ? Math.floor(r) : 15;
}

interface Sym {
  key: string;
  name: string;
  kind: number;
  depth: number;
  hasChildren: boolean;
  line: number; // name position (selectionRange)
  col: number;
  startLine: number; // full extent (range)
  endLine: number;
}

interface State {
  bufferId: number;
  path: string;
  language: string;
  symbols: Sym[];
  message: string | null; // shown instead of symbols (no LSP, no symbols, ...)
  collapsed: Set<string>; // user-collapsed keys; everything else is expanded
  selected: number;
  retries: number;
}

let enabled = false; // the user asked for the outline (toggle)
let state: State | null = null;
let mounted = false;
let mountedBufferId: number | null = null;
let generation = 0;
let rescanTimer: number | null = null;
let retryTimer: number | null = null;

// ---------------------------------------------------------------------------
// Symbols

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

function pos(r: any): { line: number; character: number } {
  return {
    line: typeof r?.line === "number" ? r.line : 0,
    character: typeof r?.character === "number" ? r.character : 0,
  };
}

function rangeOf(it: any): any {
  return it?.range ?? it?.location?.range;
}

// Handles DocumentSymbol (hierarchical) and SymbolInformation (flat).
function flatten(items: unknown, depth: number, out: Sym[]): void {
  if (!Array.isArray(items)) return;
  const sorted = (items as any[]).slice().sort((a, b) => pos(rangeOf(a)?.start).line - pos(rangeOf(b)?.start).line);
  for (const it of sorted) {
    if (!it || typeof it !== "object" || !it.name) continue;
    const range = rangeOf(it);
    const name = pos((it.selectionRange ?? range)?.start);
    const kids = Array.isArray(it.children) ? it.children : [];
    out.push({
      key: `${name.line}:${name.character}:${it.name}`,
      name: String(it.name),
      kind: Number(it.kind) || 0,
      depth,
      hasChildren: kids.length > 0,
      line: name.line,
      col: name.character,
      startLine: pos(range?.start).line,
      endLine: pos(range?.end).line,
    });
    if (kids.length > 0) flatten(kids, depth + 1, out);
  }
}

async function fetchSymbols(s: State): Promise<Sym[] | string> {
  if (!s.language) return editor.t("msg.no_lsp", { language: "?" });
  const timedOut = Symbol("timeout");
  try {
    const res = await Promise.race([
      editor.sendLspRequest(s.language, "textDocument/documentSymbol", {
        textDocument: { uri: editor.pathToFileUri(s.path) },
      }),
      editor.delay(LSP_TIMEOUT_MS).then(() => timedOut),
    ]);
    if (res === timedOut) return editor.t("msg.lsp_timeout");
    const out: Sym[] = [];
    flatten(res, 0, out);
    return out;
  } catch (_e) {
    return editor.t("msg.no_lsp", { language: s.language });
  }
}

// Deepest symbol whose range contains `line`.
function symbolAtLine(symbols: Sym[], line: number): number {
  let best = -1;
  for (let i = 0; i < symbols.length; i++) {
    const s = symbols[i];
    if (s.startLine <= line && line <= s.endLine) {
      if (best < 0 || s.depth >= symbols[best].depth) best = i;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// The tree spec

function buildSpec(s: State): unknown {
  const nerd = useNerdFont();
  let nodes: unknown[];
  let keys: string[];
  if (s.message !== null || s.symbols.length === 0) {
    const text = s.message ?? editor.t("msg.no_symbols");
    nodes = [{ text: { text, style: { fg: "ui.line_number_fg", italic: true } }, depth: 0, hasChildren: false, flush: true }];
    keys = ["__message__"];
  } else {
    nodes = s.symbols.map((sym) => {
      const entry = KIND[sym.kind];
      const icon = entry ? (nerd ? entry[0] : entry[1]) : "•";
      const color = entry ? entry[2] : "ui.line_number_fg";
      return {
        text: {
          text: `${icon} ${sym.name}`,
          inlineOverlays: [{ start: 0, end: icon.length, style: { fg: color } }],
        },
        depth: sym.depth,
        hasChildren: sym.hasChildren,
      };
    });
    keys = s.symbols.map((sym) => sym.key);
  }
  return {
    kind: "tree",
    key: TREE_KEY,
    nodes,
    itemKeys: keys,
    selectedIndex: -1, // driven by setSelectedIndex
    expandedKeys: expandedKeys(s), // initial only; setExpandedKeys afterwards
    checkable: false,
    itemHeight: 1,
    cardBorders: false,
    toggleOnClick: false,
    indentCols: 1,
  };
}

function expandedKeys(s: State): string[] {
  return s.symbols.filter((sym) => sym.hasChildren && !s.collapsed.has(sym.key)).map((sym) => sym.key);
}

function sectionTitle(s: State): string {
  const file = s.path.split("/").pop() || "";
  return `${editor.t("panel.title")} · ${file}`;
}

// ---------------------------------------------------------------------------
// Mount / unmount

function mountSection(): void {
  if (!state) return;
  if (mounted && mountedBufferId === state.bufferId) {
    editor.updateFloatingWidget(PANEL_ID, buildSpec(state));
  } else {
    // Scoped to the buffer: the host shows the section only while this
    // buffer is active and drops it (firing `cancel`) when it closes.
    editor.mountSidebarSection(PANEL_ID, buildSpec(state), sectionTitle(state), requestedRows(), {
      closable: true,
      startBlurred: true,
      scope: { buffer: state.bufferId },
    });
    mounted = true;
    mountedBufferId = state.bufferId;
  }
  editor.widgetMutate(PANEL_ID, { kind: "setExpandedKeys", widgetKey: TREE_KEY, keys: expandedKeys(state) });
  pushSelected(state.selected);
}

function unmountSection(): void {
  if (mounted) editor.unmountFloatingWidget(PANEL_ID);
  mounted = false;
  mountedBufferId = null;
}

function pushSelected(index: number): void {
  if (!state || !mounted) return;
  state.selected = index;
  editor.widgetMutate(PANEL_ID, { kind: "setSelectedIndex", widgetKey: TREE_KEY, index });
}

function clearTimers(): void {
  if (rescanTimer !== null) { editor.clearInterval(rescanTimer); rescanTimer = null; }
  if (retryTimer !== null) { editor.clearInterval(retryTimer); retryTimer = null; }
}

// ---------------------------------------------------------------------------
// Keeping it current

async function rescan(): Promise<void> {
  if (!state || !enabled) return;
  const s = state;
  const mine = ++generation;
  let result: Sym[] | string;
  try {
    result = await fetchSymbols(s);
  } catch (_e) {
    return;
  }
  if (mine !== generation || state !== s) return; // superseded
  if (typeof result === "string") {
    // keep the last good symbols on a transient failure
    if (s.symbols.length === 0) s.message = result;
  } else {
    s.symbols = result;
    s.message = null;
  }
  if (settings().follow_cursor !== false && s.symbols.length > 0) {
    s.selected = symbolAtLine(s.symbols, editor.getCursorLine());
  }
  mountSection();
  // The language server may still be starting: retry for a while.
  if (s.symbols.length === 0 && s.retries < MAX_RETRIES) {
    s.retries++;
    if (retryTimer !== null) editor.clearInterval(retryTimer);
    retryTimer = editor.setTimeout(RETRY_MS, "outline_retry");
  }
}

registerHandler("outline_retry", function () {
  retryTimer = null;
  rescan().catch(() => {});
});

registerHandler("outline_rescan", function () {
  rescanTimer = null;
  rescan().catch(() => {});
});

function scheduleRescan(): void {
  if (!state || !enabled) return;
  if (rescanTimer !== null) editor.clearInterval(rescanTimer);
  rescanTimer = editor.setTimeout(RESCAN_DEBOUNCE_MS, "outline_rescan");
}

function isRealFile(bufferId: number): boolean {
  const info = editor.getBufferInfo(bufferId);
  return !!info && !info.is_virtual && !!info.path;
}

// Follow `bufferId` (if it is a real file) and scan it.
function track(bufferId: number): void {
  if (!enabled || !isRealFile(bufferId)) return;
  const info = editor.getBufferInfo(bufferId)!;
  clearTimers();
  if (!state || state.bufferId !== bufferId) {
    state = {
      bufferId,
      path: info.path,
      language: info.language || "",
      symbols: [],
      message: editor.t("msg.loading"),
      collapsed: new Set(),
      selected: -1,
      retries: 0,
    };
    mountSection(); // show "loading…" right away
  }
  rescan().catch(() => {});
}

function splitShowingBuffer(bufferId: number): number | null {
  const info: any = editor.getBufferInfo(bufferId);
  const active = editor.getActiveSplitId();
  const splits: number[] = info?.splits ?? [];
  if (splits.includes(active)) return active;
  return splits.length > 0 ? splits[0] : null;
}

function jumpTo(sym: Sym): void {
  if (!state) return;
  const split = splitShowingBuffer(state.bufferId);
  if (split !== null) editor.scrollToLineCenter(split, state.bufferId, sym.line);
  editor.openFile(state.path, sym.line + 1, sym.col + 1);
}

// ---------------------------------------------------------------------------
// Events

registerHandler("outline_widget_event", function (e: any) {
  if (e?.panel_id !== PANEL_ID || !state) return;
  const payload = (e.payload ?? {}) as { index?: unknown; key?: unknown; expanded?: unknown; via?: unknown };
  switch (e.event_type) {
    case "cancel": // × on the header, or the buffer closed: the host already unmounted it
      mounted = false;
      mountedBufferId = null;
      clearTimers();
      if (isRealFile(state.bufferId)) enabled = false; // the user closed it with ×
      state = null;
      return;
    case "select":
    case "activate": {
      const index = typeof payload.index === "number" ? payload.index : -1;
      const sym = state.symbols[index];
      if (!sym || state.message !== null) return;
      state.selected = index;
      if (e.event_type === "activate") {
        // Enter: jump and give the keyboard back to the editor
        jumpTo(sym);
        editor.floatingPanelControl(PANEL_ID, "blur", 0);
        const split = splitShowingBuffer(state.bufferId);
        if (split !== null) editor.focusSplit(split);
      } else if (payload.via === "click") {
        jumpTo(sym); // a click previews; the keyboard stays in the outline
      }
      return;
    }
    case "expand": {
      if (typeof payload.key !== "string") return;
      const expanded = typeof payload.expanded === "boolean" ? payload.expanded : state.collapsed.has(payload.key);
      if (expanded) state.collapsed.delete(payload.key);
      else state.collapsed.add(payload.key);
      editor.widgetMutate(PANEL_ID, { kind: "setExpandedKeys", widgetKey: TREE_KEY, keys: expandedKeys(state) });
      return;
    }
  }
});

registerHandler("outline_on_activated", function (ev: any) {
  if (enabled && typeof ev?.buffer_id === "number") track(ev.buffer_id);
});

registerHandler("outline_on_opened", function (ev: any) {
  if (enabled && ev?.buffer_id === editor.getActiveBufferId()) track(ev.buffer_id);
});

registerHandler("outline_on_edit", function (ev: any) {
  if (state && ev?.buffer_id === state.bufferId) scheduleRescan();
});

registerHandler("outline_on_save", function (ev: any) {
  if (state && ev?.buffer_id === state.bufferId) {
    state.retries = 0;
    rescan().catch(() => {});
  }
});

registerHandler("outline_on_closed", function (ev: any) {
  if (state && ev?.buffer_id === state.bufferId) {
    clearTimers();
    unmountSection();
    state = null;
  }
});

registerHandler("outline_on_cursor", function (ev: any) {
  if (!state || !mounted || ev?.buffer_id !== state.bufferId) return;
  if (settings().follow_cursor === false || state.symbols.length === 0) return;
  const line = typeof ev.line === "number" ? ev.line : editor.getCursorLine();
  const index = symbolAtLine(state.symbols, line);
  if (index !== state.selected) pushSelected(index);
});

registerHandler("outline_on_config", function () {
  if (mounted) editor.floatingPanelControl(PANEL_ID, "sidebar_rows", requestedRows());
});

editor.on("widget_event", "outline_widget_event");
editor.on("buffer_activated", "outline_on_activated");
editor.on("after_file_open", "outline_on_opened");
editor.on("after_insert", "outline_on_edit");
editor.on("after_delete", "outline_on_edit");
editor.on("after_file_save", "outline_on_save");
editor.on("buffer_closed", "outline_on_closed");
editor.on("cursor_moved", "outline_on_cursor");
editor.on("config_changed", "outline_on_config");

// ---------------------------------------------------------------------------
// Commands

registerHandler("outline_toggle", function () {
  try {
    if (enabled && mounted) {
      enabled = false;
      clearTimers();
      unmountSection();
      state = null;
      return;
    }
    enabled = true;
    const id = editor.getActiveBufferId();
    if (!isRealFile(id)) {
      editor.setStatus(editor.t("msg.no_file"));
      return;
    }
    state = null; // force a fresh mount for the active buffer
    track(id);
    editor.floatingPanelControl(PANEL_ID, "reveal", 0);
  } catch (e) {
    editor.setStatus(`Outline: ${e instanceof Error ? e.message : String(e)}`);
  }
});

registerHandler("outline_focus", function () {
  if (!enabled || !mounted) (globalThis as any).outline_toggle();
  if (mounted) {
    editor.floatingPanelControl(PANEL_ID, "reveal", 0);
    editor.floatingPanelControl(PANEL_ID, "focus", 0);
  }
});

editor.registerCommand("%cmd.outline_toggle", "%cmd.outline_toggle_desc", "outline_toggle", null);
editor.registerCommand("%cmd.outline_focus", "%cmd.outline_focus_desc", "outline_focus", null);
