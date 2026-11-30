# fresh-outline

A code outline side panel for the [Fresh](https://github.com/sinelaw/fresh) editor.

It lists the symbols of the current file (classes, modules, methods, functions,
constants, ...) as reported by the language server, indented by hierarchy, in
a panel next to the editor, similar to the outline panel of Zed or VS Code.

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
- Follows the active file, refreshes on save and periodically, so symbols show
  up on their own while the language server is still starting.
- `Enter` or mouse click on a symbol jumps to it; `q` closes the panel.
- Nerd Font icons when `editor.nerd_font_icons` is enabled, plain letters
  otherwise.
- English and Italian translations.

## Install

From the Fresh package manager (once listed in the registry), or manually:

```sh
git clone https://github.com/francescob/fresh-outline ~/.config/fresh/plugins/outline
```

## Usage

Run **Outline: Toggle** from the command palette. To bind it to a key, add to
`~/.config/fresh/config.json`:

```json
"keybindings": [
  { "key": "o", "modifiers": ["alt"], "action": "outline_toggle", "when": "global" }
]
```

## Settings

Under *Settings → Plugin Settings → outline*:

| Setting | Default | Description |
|---|---|---|
| `width_percent` | `22` | Panel width, as a percentage of the window |
| `refresh_interval_ms` | `3000` | Refresh interval while the panel is open |

## Requirements

- Fresh 0.5.9 or newer.
- A language server for the file type (no LSP, no symbols).

## Related

[sinelaw/fresh#1791](https://github.com/sinelaw/fresh/issues/1791) tracks a
built-in outline panel. This plugin is a standalone implementation in the
meantime.

## License

MIT
