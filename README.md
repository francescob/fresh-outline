# fresh-outline

A code outline side panel for the [Fresh](https://github.com/sinelaw/fresh) editor.

It lists the symbols of the current file (classes, modules, methods, functions,
constants, ...) as reported by the language server, as a collapsible tree in a
section of the sidebar under the file explorer, like the outline of Zed or
VS Code.

```
 user.rb
   󰠱 User
     󰆧 full_name
     󰆧 admin?
     󰏿 ROLES
```

## Features

- Symbols from LSP `textDocument/documentSymbol`, hierarchical when the server
  supports it (works with any language that has an LSP server configured).
- Lives in the sidebar, under the file explorer; drag its divider to resize,
  `×` on its header to close it.
- Collapsible tree: classes and modules fold like folders.
- Follows the active file and highlights the symbol that contains the cursor.
- Refreshes after edits (debounced) and on save, and retries while the
  language server is still starting.
- Click a symbol to jump to it (the keyboard stays in the outline); `Enter`
  jumps and gives the keyboard back to the editor.
- Nerd Font icons when `editor.nerd_font_icons` is enabled, plain letters
  otherwise.
- English and Italian translations.

## Install

From the Fresh package manager (once listed in the registry), or manually:

```sh
git clone https://github.com/francescob/fresh-outline ~/.config/fresh/plugins/outline
```

## Usage

Run **Outline: Toggle** from the command palette, and **Outline: Focus** to move
the keyboard into it. To bind it to a key, add to
`~/.config/fresh/config.json`:

```json
"keybindings": [
  { "key": "o", "modifiers": ["alt"], "action": "outline_toggle", "when": "global" }
]
```

**Tip:** with `"sidebar": { "accordion": "exclusive" }` in `config.json` only one
sidebar section is open at a time, so the outline and the file explorer behave
like two stacked tabs: opening one collapses the other.

## Settings

Under *Settings → Plugin Settings → outline*:

| Setting | Default | Description |
|---|---|---|
| `rows` | `15` | Rows the section asks for in the sidebar (a dragged divider wins) |
| `follow_cursor` | `true` | Highlight the symbol that contains the cursor |

## Requirements

- Fresh 0.5.9 or newer.
- A language server for the file type (no LSP, no symbols).

## Related

[sinelaw/fresh#1791](https://github.com/sinelaw/fresh/issues/1791) tracks a
built-in outline panel. This plugin is a standalone implementation in the
meantime.

## License

MIT
