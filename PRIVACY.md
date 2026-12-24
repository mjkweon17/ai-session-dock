# AI Session Dock privacy notice

[한국어](PRIVACY.ko.md) · Version 1.12.2 · Updated December 24, 2026

AI Session Dock is a VS Code extension for finding and reopening local Codex and Claude Code conversations. It runs on the machine hosting the workspace extension, which can be a WSL distribution or a remote development machine. The project operates no account service, telemetry endpoint or conversation database. The extension uses installed software that can communicate with third parties.

## What the sidebar reads and displays

- **Sessions and activity.** The extension asks installed tools for local session metadata, matches open tabs and reads portions of local transcript files to determine activity. These portions may contain messages and tool results. If a title is missing, the list may show up to 80 characters of a summary or prompt. The default scope is the current workspace. Choosing **All Projects** includes other local projects. Filters narrow what is displayed. Activity tracking can continue while the sidebar is hidden.
- **What goes to the view.** The sidebar receives the provider, session key, display title, folder name, time, favorites, tab and activity states. Title search runs in the view. The extension does not send entire transcript files to the sidebar or upload conversations to the project. Renaming changes the title in the original tool. Opening a conversation hands control to its VS Code extension.
- **Usage.** An account check can return an email address, plan, remaining limits and reset times. It can contact the provider through Codex or Claude Code. These checks do not submit a model prompt. In the default automatic mode they can run while the sidebar is visible, including when the usage panel is collapsed. An account email is omitted from folded summaries and cleared from the panel when hidden.
- **MCP.** Before checking a folder for the first time, a dialog shows the target and asks for permission. Approving can start configured programs or contact remote servers. The check requests status and tool names without invoking tools. Server programs can perform their own startup actions. Only approve configurations you trust. Codex checks its effective registrations for the selected folder. Claude checks user and local registrations and excludes project `.mcp.json` and claude.ai connectors. With no open folder the target is the user home directory.
- **Local programs.** The extension starts installed CLIs and loads the Claude Agent SDK when available. It selects environment variables for the child processes, including paths, configuration, relevant authentication, proxy and certificate settings. The Codex MCP check can additionally receive names you allow in `aiSessionDock.codexMcpEnv`. Enter only the names of necessary variables. All configured programs and SDK paths must be trusted. Installed tools and MCP servers have their own data practices.

## Controls

| To do this | Use this control |
| --- | --- |
| Share the sidebar | Click the crossed-out eye in the sidebar title or run **AI Session Dock: Toggle Screen Sharing Mode**. The sidebar uses numbered labels, hides folders and emails, disables title editing and hides MCP. Opening an existing conversation requires confirmation. Other tabs, dialogs and editor contents can still be visible. |
| Hide only the email | Turn on `aiSessionDock.hideEmail`. Account checks can still return an email to the local extension host. |
| Limit usage checks | Set `aiSessionDock.usageMode` to `manual` for explicit refresh only or `off` to stop checks and hide the panel. The default is `auto`. These settings apply to usage checks only. |
| Skip MCP checks | Leave MCP collapsed and avoid its refresh button, or decline the dialog. Screen sharing mode blocks checks. |
| Select tools | Change `aiSessionDock.providers` and reload the window. |

## Storage and deletion

VS Code extension state stores favorite session IDs, the start time for tracking, read completion timestamps, usage display preferences and a reset counter. The view saves provider and status filters and folded groups. These preferences can remain until reset. The extension does not save search text, emails, limits, MCP credentials or transcripts in this state. VS Code settings are managed separately by VS Code.

Usage results stay in memory. After a check, the MCP panel keeps names and tool lists in memory for up to five minutes of normal operation, then keeps a summary. Collapsing the panel sends only summary counts, status indicators and check times. MCP approval is per folder in the current window. Changing workspace folders, changing the extra Codex environment names, resetting local data or reloading the window clears it.

Run **AI Session Dock: Reset Local Session Dock Data…** and confirm to remove favorites and read history, restore panel and filter defaults, clear this window’s cached usage and MCP results, and forget MCP approvals. Tracking starts again at reset time. The list can be rebuilt from the original tools. Reload other open windows to discard their in-memory state. This action preserves VS Code settings, sign-ins, conversations and titles. Manage original history and retention in the provider tools.

## Questions and reports

Use the [project issue tracker](https://github.com/mjkweon17/ai-session-dock/issues) for general questions. Issues are public. Remove private session titles, transcripts, folder paths, server names, emails and tokens before sharing logs or screenshots.
