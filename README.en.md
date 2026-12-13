<div align="center">
  <img src="docs/images/icon.png" alt="Zhijian" width="90" height="90">
  <h1>Zhijian · 纸间</h1>
  <p><strong>A local-first AI notebook for macOS</strong></p>
  <p>Keep your writing in Markdown. Review AI suggestions right where they belong.</p>
  <p><a href="README.md">简体中文</a> · English　｜　<a href="#quick-start">Quick start</a> · <a href="docs/local-agent.en.md">Local agent API</a> · <a href="LICENSE">MIT</a></p>
</div>

![A dark three-pane Zhijian library with an editable Markdown table in a field journal](docs/images/night.png)

Zhijian keeps each note in its own folder on your Mac. You can write, search and export offline, then bring in DeepSeek when you want a second pair of eyes. The current app interface is in **Simplified Chinese**. The guide below includes the Chinese labels for key controls.

## Write and organize

| Task | How it works |
| --- | --- |
| Start a note | Create a folder, press `⌘ N` and type a title. Press Return to start writing. Select text to format it in place. |
| Arrange images | Resize an image, edit its caption or drag it to the edge of another image to arrange them side by side or vertically. |
| Collect sources | Add code blocks, plain links or preview cards. Paste a Markdown table, edit individual cells and switch back to source view. |
| Revisit a note | Press `⇧ ⌘ F` to search titles and text. Pin, move or restore notes from Recently Deleted. |
| Focus | Press `⌘ 0` to hide the sidebars. Pick from 10 themes and 6 fonts. Set margins, font size and line and paragraph spacing per note. |
| Share | Export PDF, HTML or Markdown. Notes with local images export as a ZIP containing the Markdown file and its assets. |

## Review AI drafts in context

> “Bring back the breakfast shop from the first paragraph. End on a sound.”

![A DeepSeek suggestion appears inside a dashed outline at the end of an essay, with controls to accept or discard it](docs/images/writing.png)

The suggested ending appears in a dashed box inside your note. Click **✓** to accept it, **×** to discard it, or keep chatting to refine the draft. Pending suggestions stay out of autosaves and exports.

<sub>Both screenshots use fictional notes, a simulated assistant response and sample usage figures.</sub>

## Quick start

Build from source on an **Apple Silicon Mac running macOS 13 or later**. Install Xcode Command Line Tools with `xcode-select --install` and get an **arm64 build of [Node.js](https://nodejs.org/) 22 or later**.

```bash
git clone https://github.com/hdl794613/zhijian.git
cd zhijian
bash macos/build.sh
open "dist/纸间.app"
```

The build compiles the Swift shell, draws the app icon, copies your local Node runtime into the bundle and signs it locally. It needs no npm packages. You can move the resulting app to Applications. The build uses ad hoc signing and has no Apple notarization.

### Connect DeepSeek (optional)

1. Open **外观与偏好 → AI 模型与摘要设置** (Appearance & Preferences → AI settings). Enter your own [DeepSeek API key](https://platform.deepseek.com/). macOS Keychain stores the key.
2. Select a passage or click **AI 写作** (AI writing). Choose a note, a folder or automatic scope. The scope limits editing targets. The assistant can still read other notes in the library for context.
3. Click **更新全部摘要** (Update all summaries) to process missing summaries and changed note bodies, then refresh the relevant folder summaries. Ordinary editing never triggers a summary request. The sidebar shows daily token counts, recent cache hits and estimated costs.

AI requests send your instructions and relevant material the assistant reads to DeepSeek. Your provider account is billed for those calls. Web search, link previews and remote images can also contact external services.

## Files and local agents

The library lives in `~/Documents/Zhijian/`. Each note contains `note.md`, `meta.json`, `assets/` and an optional `summary.md`. Back up the entire library, including its attachments. The files are stored in plain text.

The built-in assistant waits for you to accept a draft. External agents use a separate Unix socket. Access is **off by default**. While Zhijian is open, click **本地 Agent** in the lower-right corner and select **只读** for read access. Enable **读写** only when an external tool needs to write directly.

```bash
node scripts/zhijian.mjs health
node scripts/zhijian.mjs folders
node scripts/zhijian.mjs notes "harbor"
```

Processes with access to the socket under the same macOS user share the selected permission. Write access allows direct edits and deletions. Clients must supply the revision they read when updating or deleting a note. Stale writes are rejected. See the [API and CLI guide](docs/local-agent.en.md).

## Development

Swift and AppKit host a WKWebView editor in `public/`. The local service in `server.mjs` handles AI tools, `library.mjs` manages note files, and `agent-socket.mjs` defines what external agents can access.

```bash
npm test                      # Core tests in temporary libraries
npm ci                        # Playwright for UI tests
npx playwright install chromium
npm run test:all              # Core, UI, block editing and workspace checks
```

[Issues](https://github.com/hdl794613/zhijian/issues) and pull requests are welcome. Use fictional notes in examples and remove credentials and identifying information before sharing logs or screenshots.

[MIT License](LICENSE) · [简体中文说明](README.md)
