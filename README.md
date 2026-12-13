<div align="center">
  <img src="docs/images/icon.png" alt="纸间" width="90" height="90">
  <h1>纸间 · Zhijian</h1>
  <p><strong>一款为 Mac 设计的本地优先 AI 笔记应用</strong></p>
  <p>用 Markdown 保存原稿，在正文里逐段审阅 AI 的建议。</p>
  <p>简体中文 · <a href="README.en.md">English</a>　｜　<a href="#快速开始">快速开始</a> · <a href="docs/local-agent.md">本地 Agent 接口</a> · <a href="LICENSE">MIT</a></p>
</div>

![纸间的浅色写作界面，右侧是灵感 AI，文末有一段等待采纳的草稿](docs/images/writing.png)

> **试着说一句**　用声音收尾，和开头的早餐店呼应。

「灵感 AI」会把续写的段落放进正文的虚线框。你可以连着上下文一起读，点 **✓** 写入，点 **×** 放弃，或者继续对话，让它再改一版。未采纳的草稿不会进入自动保存或导出文件。

## 写作与整理

| 想做什么 | 在纸间里怎么做 |
| --- | --- |
| 快速记下想法 | 创建文件夹，按 `⌘ N` 新建笔记，写完标题按回车。选中文字就能改标题层级、引用或强调样式。 |
| 排好图文 | 拖动图片边缘调整大小，点击编辑图注。把图片拖向另一张的左右或上下边缘，即可横排或竖排。 |
| 整理资料 | 插入代码块、链接或网页预览卡片。粘贴 Markdown 表格后直接编辑单元格，也可以切回原文。 |
| 找到旧笔记 | 按 `⇧ ⌘ F` 搜索标题与正文。支持置顶、移动和从「最近删除」恢复。 |
| 安静写作 | 按 `⌘ 0` 隐藏两侧列表。可选 10 种主题、6 种字体，逐篇调整字号、页边距、行距和段距。 |
| 分享作品 | 导出 PDF、HTML 或 Markdown。带本地图片的 Markdown 会把正文和附件一起打成 ZIP。 |

![纸间夜墨主题下的三栏笔记库与可编辑的 Markdown 表格](docs/images/night.png)

<sub>截图使用虚构笔记、模拟的 AI 回复和用量数据。当前应用界面为简体中文。</sub>

## 快速开始

支持 **Apple Silicon Mac · macOS 13 及以上**。当前通过源码安装，需要 Xcode Command Line Tools 和 **arm64 Node.js 22 或更新版本**。可先用 `xcode-select --install` 安装命令行工具，从 [Node.js 官网](https://nodejs.org/) 获取 Node.js。

```bash
git clone https://github.com/hdl794613/zhijian.git
cd zhijian
bash macos/build.sh
open "dist/纸间.app"
```

构建脚本编译 Swift 窗口、生成图标、打包本机 Node 运行时并完成本地签名。构建应用无需安装 npm 依赖。生成的应用可移到「应用程序」文件夹。此版本采用本地签名，未经 Apple 公证。

### 启用 AI（可选）

1. 打开 **外观与偏好 → AI 模型与摘要设置**，填写自己的 [DeepSeek API 密钥](https://platform.deepseek.com/)。密钥保存在 macOS 钥匙串。
2. 选中文字，或点击 **AI 写作**。可以指定笔记、文件夹，或让 AI 自行查找材料。写作范围限制编辑目标，AI 仍可按需读取库内其他笔记作为参考。
3. 点击 **更新全部摘要** 才会生成摘要。纸间只处理缺少摘要或正文有变化的笔记，并更新相关文件夹的汇总。侧栏可查看每日 Token、缓存命中率和预估费用。

日常写作、搜索和导出无需账号或密钥。使用 AI 时，指令和模型读取的相关内容会发送到 DeepSeek，费用由你的账户承担。网页搜索、链接预览和远程图片会访问外部服务。详见 [AI 工具、缓存与计费](docs/agent-design.md)。

## 你的文件与本地 Agent

默认笔记库位于 `~/Documents/Zhijian/`。每篇笔记独占一个目录，保存 `note.md`、`meta.json`、`assets/` 和可选的 `summary.md`。文件以普通文本和附件保存，请自行备份整个笔记库。

纸间内置的写作助手需要你采纳草稿。**外部本地 Agent** 则使用独立的 Unix 套接字接口，默认关闭。打开纸间，在右下角选择「只读」即可搜索和读取。只有需要直接修改笔记时才启用「读写」。

```bash
node scripts/zhijian.mjs health
node scripts/zhijian.mjs folders
node scripts/zhijian.mjs notes "散步"
```

同一 Mac 用户下有权访问套接字的程序共享该权限。开启读写后，外部工具可以直接修改或删除笔记。更新和删除都必须提交读取时的版本号，过期写入会被拒绝。完整示例见 [本地 API 与命令行指南](docs/local-agent.md)。

## 开发与测试

桌面端使用 Swift、AppKit 和 WKWebView。`public/` 是编辑器，`library.mjs` 管理文件，`server.mjs` 提供本地服务和 AI 工具，`agent-socket.mjs` 限定外部 Agent 的访问范围。

```bash
npm test                      # 核心测试，使用临时笔记库
npm ci                        # 安装开发用的 Playwright
npx playwright install chromium
npm run test:all              # 加上界面、组件和工作区测试
```

欢迎提交 [Issue](https://github.com/hdl794613/zhijian/issues) 和 Pull Request。复现问题时请使用虚构笔记，移除密钥和个人信息。

[MIT License](LICENSE) · [English documentation](README.en.md)
