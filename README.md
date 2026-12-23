# AI Session Dock

**All your AI coding sessions, in one place.**

Find a Codex or Claude Code conversation in the VS Code sidebar and reopen it in its original editor tab. When you have several tasks running, combine **Open tabs** (열린 탭) with **Completed** (완료) to see which open sessions have a reply waiting for you.

[한국어 사용법](README.ko.md) · [Data and network access](#data-and-network-access) · [Build from source](#build-from-source)

**Preview for WSL on Linux x64.** The UI is currently in Korean. Usage and MCP timestamps use Korea Standard Time. The extension is available here as source code. There is no Marketplace release yet.

<img src="docs/sidebar.png" width="358" alt="AI Session Dock with a favorite, one running session, one unread reply and collapsed MCP and usage panels">

The screenshot uses fictional sessions and accounts.

## What you can do

- Search titles across both tools, including older sessions. Long titles show the matching words in context.
- Switch between the current workspace and all projects. Star a conversation to keep it at the top.
- See open tabs, work in progress and unread replies. Hover over the list to pause reordering while status indicators continue to update.
- Rename a session in the original tool, or open it beside the current editor.
- Check remaining usage, reset times and MCP server status. These depend on the provider and installed versions.

## Before you install

Use a trusted WSL workspace in desktop VS Code. Install the extension for each provider you use in that environment, then sign in directly with the provider.

- **Codex** needs a compatible local Codex CLI with app-server support. The extension looks in the installed Codex extension, then `~/.local/bin`, then `PATH`.
- **Claude Code** needs a compatible Claude Agent SDK in the VS Code server's Linux x64 SDK cache. A fresh installation of Claude Code may lack this cache. AI Session Dock does not download the SDK. Reopening a session requires its original project or a related Git worktree.

If one provider fails to load, you can still use the other. Native Windows, macOS and other architectures have not been verified. Provider updates may affect editor commands, tab matching and usage reporting.

## Build from source

Use Node.js 24, npm and Python 3.10 or newer in WSL. The core tests and package script need no npm dependencies.

```sh
git clone https://github.com/mjkweon17/ai-session-dock.git
cd ai-session-dock
npm test
npm run package
```

In the WSL window, run **Extensions: Install from VSIX...** and select the generated `.vsix`. Run **AI Session Dock: Show Sessions** from the Command Palette. Open the overlapping speech bubbles in the Activity Bar to return to the list.

| Shortcut in the sidebar | Action |
| --- | --- |
| Ctrl+F | Focus title search |
| ↓ / ↑ | Select a session or return to search |
| Enter | Open the selected session or the first visible search result |
| Ctrl+Enter | Open beside the current editor |
| F2 | Rename the original conversation |
| Esc | Dismiss a menu, clear search, then reset status filters |

An open Codex tab is reused in its existing editor group. An unread badge clears when you open the conversation through the sidebar. Reading it directly in a provider tab may leave the badge visible.

## Data and network access

- **Session data.** The extension reads local session metadata and watches recent activity in local transcript files. If a title is missing, a summary or part of the first prompt may be visible in the list. Renaming writes to the provider's session. Favorites do not extend the provider's retention policy.
- **Local preferences.** VS Code stores favorite IDs, activity tracking and read timestamps, filters and panel preferences. The extension has no separate account or analytics service.
- **Usage.** While the sidebar is visible, the extension can query both providers for account email and usage limits, even with the usage panel collapsed. These checks can contact provider services. Claude usage reporting uses an experimental SDK interface.
- **MCP.** Expanding or refreshing the MCP panel, or switching projects there, can start configured server processes and contact remote services. Only check configurations you trust. The check asks for server status and tool names. It does not invoke tools or send a model prompt. Results reflect a separate connection check and can differ from an individual chat.

## Testing and reports

The Node tests use synthetic data. Some integration tests skip when corresponding CLIs or an SDK are unavailable. To run the optional browser suite, install Playwright 1.59.1 locally with `npm install --no-save --package-lock=false playwright@1.59.1`, run `npx playwright install chromium`, then run `node test/browser.cjs`.

[Report a problem](https://github.com/mjkweon17/ai-session-dock/issues) with your OS, VS Code and provider versions, expected behavior and steps to reproduce. Remove private titles, transcripts, tokens, account details, paths and server names before sharing.

## License

[MIT](https://github.com/mjkweon17/ai-session-dock/blob/main/LICENSE). AI Session Dock is an independent project. OpenAI, Anthropic and Microsoft do not sponsor or endorse it.
