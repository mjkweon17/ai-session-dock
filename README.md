# ![AI Session Dock — Codex and Claude Code in one sidebar](docs/banner-en.png)

[Install from Marketplace](https://marketplace.visualstudio.com/items?itemName=mjkweon17.ai-session-dock) · [한국어](README.ko.md) · [Quick start](#quick-start) · [FAQ](#faq) · [Guide](docs/guide.md) · [Privacy](PRIVACY.md) · [GitHub VSIX](https://github.com/mjkweon17/ai-session-dock/releases/latest)

**Which tab needs you next?** AI Session Dock brings local Codex and Claude Code conversations into one VS Code sidebar. See which sessions need your input, find unread replies and jump back into the original editor tab.

Choose **Open Tabs** to narrow seven sessions to four. Add **Unread** to see the three with new replies.

<p align="center">
  <img src="docs/demo-en.gif" width="380" alt="Selecting Open Tabs and then Unread leaves three open conversations with new replies. Clearing the filters restores the list.">
</p>

[View a still screenshot](docs/sidebar-en.png) · All examples use fictional sessions, accounts and servers.

## Quick start

Use desktop VS Code 1.100 or newer in a trusted workspace. We verified VSIX installation and activation on Windows x64, macOS on Apple silicon and Ubuntu x64. We also tested local integrations in WSL (Linux x64). [See what the tests cover](docs/guide.md#automated-checks).

To avoid automatic account and usage checks, set `aiSessionDock.usageMode` to `manual` or `off` **before opening the sidebar**. The default `auto` can contact providers while the sidebar is visible, even with usage collapsed. MCP checks ask first and can start configured servers. [Review data and network access](PRIVACY.md).

1. **Choose your environment.** Open the window where you work. A WSL window reads the history inside that distribution. Install the Codex or Claude Code extension there and sign in to the tool you use. Either tool works on its own. AI Session Dock does not require GitHub Copilot.
2. **Install <img src="media/icon.png" width="18" alt=""> AI Session Dock.** Search for `mjkweon17.ai-session-dock` in Extensions and select **Install** in the window where you work. You can also [install the VSIX from GitHub](#install-from-github).
3. **Check the setup.** Press `F1` and run **AI Session Dock: Check Setup**. It detects local extensions, executables and SDK files without checking your login. After changing a path or provider, run **Developer: Reload Window**.
4. **Open the sidebar.** Run **AI Session Dock: Show Sessions**. Click a title to resume, or choose **New Session** to start a conversation.

### Install from GitHub

Under **Assets** on the [latest GitHub release](https://github.com/mjkweon17/ai-session-dock/releases/latest), download the file ending in `.vsix`. In your target VS Code window, press `F1`, run **Extensions: Install from VSIX...** and select the file. Continue with step 3 above.

To build from source, use Node.js 24, npm and Python 3.10 or newer. Run `npm test` and then `npm run package` in the root of a [source checkout](https://github.com/mjkweon17/ai-session-dock). If Windows uses the Python launcher, run `py -3 scripts/package.py` in place of the second command.

## Work across conversations

| In the sidebar | What to do |
| --- | --- |
| Blue line on the left | The session has an open editor tab. The stronger line marks the active one. |
| **Running** | A reply or tool call is in progress. Choose this filter to see ongoing work. |
| **Needs Input** | Answer a structured question in the original tab. These sessions stay in **Running**. This excludes ordinary chat questions and permission dialogs. |
| **Unread** | Open the session from the list to clear the dot. Selecting the filter leaves replies unread. |

- **Find an older chat.** Switch to **All Projects** and search by title or issue number. Search includes titles beyond **Show more**. Star a conversation to keep it at the top.
- **Keep two sessions side by side.** Select a row with the arrow keys and press `Ctrl+Enter` (`⌘Enter` on macOS). An already open Codex session reuses its tab.
- **Rename the original.** Press `F2` on an editable row. The new title is saved in Codex or Claude Code. Favorites and read markers are local to AI Session Dock.

## Usage and MCP connections

<p align="center">
  <a href="docs/usage-en.png"><img src="docs/usage-en.png" width="47%" alt="Remaining usage for both tools, including separate Claude weekly total and model limits"></a>
  <a href="docs/mcp-en.png"><img src="docs/mcp-en.png" width="47%" alt="MCP server comparison showing a connected server in Codex that needs authentication in Claude Code"></a>
</p>

**Remaining usage** shows the signed-in account, available limits and reset times in your local time zone. Select the reset heading to show time remaining. Claude can report separate overall and model-specific weekly limits.

**MCP Connections** compares server status and available tool names for a folder. The first check per folder in this window asks for permission. It can start processes and contact services. The check does not call tools or send a model prompt. Results can differ from a particular chat.

## FAQ

**Why is a session missing?**

**Current Workspace** matches the exact root folders in the window. Try **All Projects** for subfolders, clear filters and refresh. Check that you are in the right local, WSL or remote window. [Tool detection and custom paths](docs/guide.md#tool-detection)

**Why can I see a chat but not open or rename it?**

Opening needs the original VS Code extension. Claude Code resumes from the first workspace folder or a related Git worktree. If prompted, open the original folder in a new window. Without a compatible Claude Agent SDK, local transcripts can appear read-only. Screen sharing mode also disables renaming.

**Why is a reply still unread after I read the tab?**

The dock tracks opens from its own list. Select the session there to acknowledge the latest reply. A later reply gets a new dot.

**How do I share my screen safely?**

Click the crossed-out eye in the sidebar title. Screen sharing mode replaces titles with numbers, masks folders and emails, and hides MCP. Other tabs and dialogs remain visible. To hide just your email, enable `aiSessionDock.hideEmail`. Neither option turns off usage checks.

**Where is my history stored?**

Your tools keep the original conversations and control retention. AI Session Dock reads local metadata and parts of transcripts. It has no separate account, conversation database or analytics service. **AI Session Dock: Reset Local Session Dock Data…** clears the dock’s preferences and read history after confirmation. Your chats, titles and VS Code settings stay intact.

[User guide](docs/guide.md) · [Report a problem](https://github.com/mjkweon17/ai-session-dock/issues) · [MIT license](https://github.com/mjkweon17/ai-session-dock/blob/main/LICENSE)

Please remove private titles, paths, emails, server names and credentials from public reports. AI Session Dock is an independent project unaffiliated with OpenAI, Anthropic or Microsoft.
