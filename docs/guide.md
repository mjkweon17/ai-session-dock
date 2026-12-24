# AI Session Dock user guide

[Quick start](../README.md#quick-start) · [한국어](guide.ko.md) · [Privacy notice](../PRIVACY.md)

[Shortcuts](#shortcuts) · [Tool detection](#tool-detection) · [Settings](#settings) · [Activity](#activity) · [Usage](#remaining-usage) · [MCP](#mcp-connections)

## Shortcuts

| Shortcut in the sidebar | Action |
| --- | --- |
| Ctrl+F or ⌘F on macOS | Focus title search |
| ↓ / ↑ | Select a session or return to search |
| Enter | Open the selected session or the first visible search result |
| Ctrl+Enter or ⌘Enter on macOS | Open beside the current editor |
| F2 | Rename the original conversation |
| Esc | Dismiss a menu, clear search, then reset status filters |

Use `⌘` in place of `Ctrl` on macOS. Arrow keys do not mark replies as read. Move down at the end of a group to reveal more results.

## Tool detection

Press `F1` and run **AI Session Dock: Check Setup** to see the extension host, enabled providers and detected files. This checks file availability only. It cannot verify compatibility or sign-in. Select **Open Settings** to adjust the settings below. After installing a tool or changing providers or paths, run **Developer: Reload Window**.

| Tool | Listing and renaming | Opening and resuming |
| --- | --- | --- |
| Codex | A compatible CLI with app-server support. Includes local CLI and VS Code conversations. Archived sessions and subagent work are excluded. | Install the Codex extension in this window. An open tab is reused in its existing editor group. |
| Claude Code | A compatible Claude Agent SDK. Usage and MCP checks also need the Claude CLI. | Install the Claude Code extension. Open the original project as the first workspace folder or use a related Git worktree. |

When automatic detection cannot load a compatible Claude SDK, the sidebar can list recognized local transcripts and track activity in read-only mode. It samples the beginning and end of files. Some sessions or titles may be missing. An invalid explicit SDK path prevents this fallback. Clear the path and reload the window to restore automatic detection.

AI Session Dock does not impose a separate 30-day cutoff, extend history retention or back up conversations. Listing and renaming do not submit model prompts.

## Settings

By default, the sidebar and dialogs follow the VS Code display language. They use Korean for Korean locales and English for all others. To switch immediately, open Settings, search for **AI Session Dock Language** and select **Automatic**, **한국어** or **English**. Command Palette entries and setting descriptions follow the VS Code display language independently. Session titles, folder names and user input are preserved.

| Setting | Value |
| --- | --- |
| `aiSessionDock.language` | `auto` (default), `ko` or `en`. Applies immediately. |
| `aiSessionDock.privacyMode` | Enable screen sharing mode. Off by default. |
| `aiSessionDock.hideEmail` | Hide account emails even with the usage panel open. Off by default. |
| `aiSessionDock.usageMode` | `auto` (default), `manual` for refresh only, or `off` to hide the panel and stop usage checks. |
| `aiSessionDock.codexMcpEnv` | Additional environment variable names for Codex MCP checks only. Empty by default. Never enter secret values. |
| `aiSessionDock.providers` | `auto` shows detected tools. Choose `codex`, `claude` or `both` to control the list, usage and MCP checks. |
| `aiSessionDock.codexPath` | Absolute path to the Codex executable. |
| `aiSessionDock.claudePath` | Absolute path to the Claude Code executable. |
| `aiSessionDock.claudeSdkPath` | Absolute path to the Claude Agent SDK's `sdk.mjs` or its directory. |

Leave paths blank for automatic detection. The extension checks bundled executables, common installation directories and `PATH`. On Windows, point to native `.exe` files. It looks for the SDK in VS Code desktop and server caches and common user npm directories. It does not download the SDK. Only specify files you trust. An explicit path overrides discovery, so clear an invalid SDK path to restore read-only access.

If you use custom session directories, make sure the extension host sees `CODEX_HOME` or `CLAUDE_CONFIG_DIR`. Provider updates may affect editor commands, tab matching and usage reporting.

## Privacy controls

Click the crossed-out eye in the sidebar title to turn **Screen Sharing Mode** on or off. It replaces titles with numbered labels, hides folder names and account emails, and closes MCP. The sidebar asks before opening a conversation. Other VS Code tabs can still be visible. For data sources, retention and controls, read the [privacy notice](../PRIVACY.md).

Run **AI Session Dock: Reset Local Session Dock Data…** to clear favorites, read markers, panel preferences, filters and this window’s cached checks after confirmation. Original conversations and VS Code settings are preserved.

## Finding sessions

- Click the speech bubble above a tray in the Activity Bar, or run **AI Session Dock: Show Sessions**. **New Session** offers your enabled editor extensions. If there is just one, it opens directly.
- **Current Workspace** matches the exact roots of this window. Choose **All Projects** to include subfolders and other projects on the same host. Search checks titles, including collapsed groups and rows beyond the first 60 in a group. Hover for the full title.
- Filter by tool, then combine **Open Tabs** with either **Running** or **Unread**. Click an active filter again to remove it. Counts reflect your search and provider. **Open Tabs** counts each session once and narrows both activity counts.
- A search or status filter temporarily expands matching groups. When the pointer is over the list or a menu is open, new rows and automatic reordering wait. Status, tab markers and counts still update. A dimmed result leaves the filter when you move away. Manual changes apply immediately.
- Use the refresh button in the sidebar title if a recent session is missing.

## Tabs and favorites

- Click to resume or use **Open to the Side** from the context menu. A thin line marks an open tab. In split editors the stronger highlight follows the selected tab in the active group.
- Codex tab matching uses session IDs where available. The dock remembers Claude tabs opened from the list when their titles match. Existing Claude tabs and new Codex tabs without IDs may rely on a unique title. Duplicate or missing titles can prevent a match.
- Hover over a title and click the pencil, or use `F2`. Enter one line of up to 200 characters. If the original changed first, refresh and retry. An existing tab may show the old title until its provider reloads.
- Use the star or the row menu to add a favorite. Remove the star to return the conversation to its date group.

## Activity

- **Running** includes tool calls and **Needs Input**. The question mark comes from recognizable structured questions in local records. Answer in the original tab to resume. Opening the tab alone does not answer a question.
- **Unread** applies to replies completed after tracking started. Open from the dock to clear the dot. Opening during a run does not acknowledge a later reply. Filtering, starring, renaming and refreshing do not clear the dot.
- The dock relies on recent local activity records. Status can be delayed or unavailable. After 30 minutes without progress a session stops showing as running. The dock stores favorite IDs, tracking start time and read timestamps in VS Code extension state.

## Remaining usage

- Expand the panel for the account, remaining percentages and reset times. The clock follows the time zone of the device displaying VS Code. Click the reset heading to switch to time remaining. The panel remembers this preference.
- The compact view summarizes general limits. Model limits appear separately when Claude supplies them. A dash means the value is unavailable. It does not mean zero. Codex usage requires ChatGPT sign-in. Claude usage relies on an experimental SDK interface.
- Automatic mode groups completion-triggered checks within a 30-second cooldown and rechecks limits after resets. Reopening the panel to display your email may recheck your account sooner. There is no fixed 30-second polling loop.
- In manual mode, expand and refresh to see the email again. Set usage to `off` to stop usage checks. Hiding an email alone does not stop them. A failure in one tool leaves the other tool and the session list available.

## MCP connections

- Open **MCP Connections** below the list. It shares space with usage, so expanding one panel collapses the other. Pick a target folder if multiple roots are open. The default is the first root, or the user home directory without a folder. The session scope selector is independent.
- The first check per folder in this window asks for permission. Only approve trusted configurations. A check can launch programs and contact remote services. It requests status and tool names without invoking tools, sending a prompt or changing settings. Closing the panel or hiding the sidebar cancels pending checks.
- Counts show connected servers over registered servers, including disabled ones. A dash means the check was unavailable. A plus sign flags omitted names. Select a server for status guidance or expand a connected server’s tool list. A connection can succeed with no tools.
- Details stay in memory for up to five minutes, then only a summary remains. Reopen the panel or press refresh for a fresh check. Delayed or failed checks may retry earlier on reopen. There is no continuous polling.
- Results describe a separate connection check. Codex uses registrations effective for the selected folder. Claude uses user and local registrations, excluding project `.mcp.json` and claude.ai connectors. Environment differences can affect results. A connected server may still require permissions in a chat.

## Automated checks

[GitHub Actions](https://github.com/mjkweon17/ai-session-dock/actions/workflows/ci.yml) runs two jobs on each of Windows Server 2025 (x64), macOS 15 (Apple silicon) and Ubuntu 24.04 (x64). Pushes and pull requests to `main` use stable VS Code. To check the minimum supported version, select `1.100.0` under **Run workflow**.

- **Tests and VSIX** runs the Node.js 24 tests, checks package contents with Python 3.12 and builds the VSIX. It skips tests that require local Codex or Claude components.
- **VS Code and Chromium** installs the VSIX built from the same commit in a temporary desktop VS Code profile. It opens the sidebar in a folder with spaces and Korean characters, refreshes the list and toggles privacy mode. A separate Chromium test exercises the English and Korean interfaces with fictional sessions, usage and MCP results.

CI uses synthetic data and skips signed-in conversations, live usage and personal MCP servers. The [Release workflow](https://github.com/mjkweon17/ai-session-dock/actions/workflows/release.yml) runs CI on every push to `main`. A version increase triggers publication after all checks pass. Pull requests and ordinary edits only run tests. [Release instructions](https://github.com/mjkweon17/ai-session-dock/blob/main/RELEASING.md)

To repeat the installation check locally, build the VSIX, run `npm install --no-save --package-lock=false --ignore-scripts @vscode/test-electron@4.0.0` and run `node test/vscode.cjs` from the project root. On headless Linux use `xvfb-run -a node test/vscode.cjs`.

## Testing and regenerating the examples

- Run `npm test` on Node.js 24. Optional integrations use synthetic sessions. Set `AI_SESSION_DOCK_TEST_CODEX` and `AI_SESSION_DOCK_TEST_CLAUDE` to the respective binary paths and `AI_SESSION_DOCK_TEST_CLAUDE_SDK` to the SDK’s `sdk.mjs`. Some checks skip if the corresponding local components are absent.
- For browser tests and documentation captures, run `npm install --no-save --package-lock=false playwright@1.59.1 sharp@0.35.4`, then `npx playwright install chromium`. The examples use Lato and Malgun Gothic. Run `node test/browser.cjs` for the synthetic webview suite.
- Performance checks are `node --expose-gc test/bench-host.cjs`, `node --expose-gc test/bench-activity.cjs` and `node test/bench-webview.cjs`. Each accepts a source directory for comparison. Browser measurements include layout and exclude VS Code IPC and paint.
- From the repository root run `node scripts/render-banner.cjs` and `node scripts/capture-demo.cjs docs`. Add `--stills` to skip the GIFs. The captures use only fictional data. After editing `media/icon.svg`, regenerate the color icon with `node scripts/render-icon.cjs`. The Activity Bar uses a separate monochrome `media/sessions.svg`.
- Inspect all changed images, including the full animations, before updating their reviewed hashes in `scripts/package.py`. Run `python3 -B test/package_test.py` to test the packaging checks. The allowlist and final archive scans can miss sensitive content. Review the files before sharing a VSIX.
