import AppKit
import CoreGraphics
import Foundation
import Security
import UniformTypeIdentifiers
import WebKit

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var server: Process?
    private var serverOutput = ""
    private var origin: URL?
    private var shuttingDown = false
    private var allowClose = false
    private var allowTerminate = false
    private var flushToken: UUID?
    private var flushCompletions: [(Bool) -> Void] = []
    private var pdfRenderer: PDFRenderer?
    private let uiSession = UUID().uuidString
    private let aiBridgeToken = UUID().uuidString
    private let aiKeyService = "io.github.hdl794613.zhijian.deepseek"

    func applicationDidFinishLaunching(_ notification: Notification) {
        installMenu()
        createWindow()
        startServer()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if allowTerminate { return .terminateNow }
        flushPending { [weak self] saved in
            if saved { self?.allowTerminate = true }
            NSApp.reply(toApplicationShouldTerminate: saved)
        }
        return .terminateLater
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if allowClose { return true }
        flushPending { [weak self] saved in
            guard saved else { return }
            self?.allowClose = true
            self?.window.close()
        }
        return false
    }

    func applicationWillTerminate(_ notification: Notification) {
        shuttingDown = true
        if let server, server.isRunning {
            server.terminate()
            server.waitUntilExit()
        }
    }

    private func installMenu() {
        let menu = NSMenu()
        let app = NSMenuItem()
        app.submenu = NSMenu(title: "纸间")
        app.submenu?.addItem(withTitle: "关于纸间", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.submenu?.addItem(NSMenuItem.separator())
        app.submenu?.addItem(withTitle: "退出纸间", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        menu.addItem(app)

        let file = NSMenuItem()
        file.submenu = NSMenu(title: "文件")
        let newNote = file.submenu!.addItem(withTitle: "新建笔记", action: #selector(newNote(_:)), keyEquivalent: "n")
        newNote.target = self
        let newFolder = file.submenu!.addItem(withTitle: "新建文件夹", action: #selector(newFolder(_:)), keyEquivalent: "N")
        newFolder.target = self
        let save = file.submenu!.addItem(withTitle: "保存", action: #selector(saveNote(_:)), keyEquivalent: "s")
        save.target = self
        file.submenu?.addItem(NSMenuItem.separator())
        let reveal = file.submenu!.addItem(withTitle: "显示笔记文件夹", action: #selector(showNotesFolder(_:)), keyEquivalent: "")
        reveal.target = self
        menu.addItem(file)

        let edit = NSMenuItem()
        edit.submenu = NSMenu(title: "编辑")
        edit.submenu?.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        edit.submenu?.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.submenu?.addItem(NSMenuItem.separator())
        edit.submenu?.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.submenu?.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.submenu?.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.submenu?.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        menu.addItem(edit)

        let view = NSMenuItem()
        view.submenu = NSMenu(title: "显示")
        for (title, action, key, modifiers) in [
            ("搜索笔记", #selector(searchNotes(_:)), "f", NSEvent.ModifierFlags([.command, .shift])),
            ("切换专注写作", #selector(toggleFocus(_:)), "0", [.command]),
            ("外观与偏好", #selector(showPreferences(_:)), ",", [.command])
        ] {
            let item = view.submenu!.addItem(withTitle: title, action: action, keyEquivalent: key)
            item.keyEquivalentModifierMask = modifiers
            item.target = self
        }
        menu.addItem(view)
        NSApplication.shared.mainMenu = menu
    }

    @objc private func searchNotes(_ sender: Any?) { webView.evaluateJavaScript("window.notesCommands?.search?.()") }
    @objc private func toggleFocus(_ sender: Any?) { webView.evaluateJavaScript("window.notesCommands?.focusMode?.()") }
    @objc private func showPreferences(_ sender: Any?) { webView.evaluateJavaScript("window.notesCommands?.appearance?.()") }

    @objc private func newNote(_ sender: Any?) {
        webView.evaluateJavaScript("window.notesCommands?.newNote?.()", completionHandler: nil)
    }

    @objc private func newFolder(_ sender: Any?) {
        webView.evaluateJavaScript("window.notesCommands?.newFolder?.()", completionHandler: nil)
    }

    @objc private func saveNote(_ sender: Any?) {
        flushPending { _ in }
    }

    @objc private func showNotesFolder(_ sender: Any?) {
        let data = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Zhijian", isDirectory: true)
        NSWorkspace.shared.open(data)
    }

    private func createWindow() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "native")

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        webView.setValue(false, forKey: "drawsBackground")

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 810),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "纸间"
        window.minSize = NSSize(width: 900, height: 620)
        window.delegate = self
        window.contentView = webView
        window.center()
        window.setFrameAutosaveName("ZhijianMainWindow")
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        showStatus("正在打开纸间…")
    }

    private func flushPending(_ completion: @escaping (Bool) -> Void) {
        guard origin != nil else { completion(true); return }
        flushCompletions.append(completion)
        if flushToken != nil { return }
        let token = UUID()
        flushToken = token
        webView.callAsyncJavaScript("if (typeof window.flushNotes !== 'function') return false; await window.flushNotes(); return true",
                                    arguments: [:], in: nil, in: .page) { [weak self] result in
            switch result {
            case .success(let value):
                self?.finishFlush(token: token, saved: (value as? Bool) == true)
            case .failure(let error):
                self?.finishFlush(token: token, saved: false, reason: error.localizedDescription)
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in
            self?.finishFlush(token: token, saved: false, reason: "保存等待时间过长。")
        }
    }

    private func finishFlush(token: UUID, saved: Bool, reason: String? = nil) {
        guard flushToken == token else { return }
        flushToken = nil
        let completions = flushCompletions
        flushCompletions.removeAll()
        completions.forEach { $0(saved) }
        if !saved {
            let alert = NSAlert()
            alert.messageText = "笔记尚未保存"
            alert.informativeText = (reason.map { "\($0)\n\n" } ?? "") + "窗口会保持打开。请检查保存状态后重试。"
            alert.addButton(withTitle: "继续编辑")
            alert.beginSheetModal(for: window)
        }
    }

    private func showStatus(_ message: String) {
        let safe = message.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
        webView.loadHTMLString("""
            <!doctype html><meta charset="utf-8"><style>body{margin:0;background:#f6f5f1;color:#416d5e;font:15px -apple-system,system-ui;display:grid;place-items:center;height:100vh}div{text-align:center}b{display:grid;place-items:center;width:60px;height:60px;margin:0 auto 20px;background:#416d5e;color:#fff;border-radius:18px;font:32px Georgia}</style><div><b>纸</b>\(safe)</div>
            """, baseURL: nil)
    }

    private func startServer() {
        guard let resources = Bundle.main.resourceURL else {
            showStatus("应用资源缺失，请重新安装纸间。")
            return
        }
        let node = resources.appendingPathComponent("runtime/node")
        let script = resources.appendingPathComponent("app/server.mjs")
        let data = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Zhijian", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: data, withIntermediateDirectories: true)
            let process = Process()
            process.executableURL = node
            process.arguments = [script.path]
            process.currentDirectoryURL = resources.appendingPathComponent("app", isDirectory: true)
            var environment = ProcessInfo.processInfo.environment
            environment["HOST"] = "127.0.0.1"
            environment["PORT"] = "0"
            environment["DATA_DIR"] = data.path
            environment["AI_BRIDGE_TOKEN"] = aiBridgeToken
            environment["ZHIJIAN_UI_SESSION"] = uiSession
            let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            environment["ZHIJIAN_SOCKET"] = support.appendingPathComponent("Zhijian/Agent/notes.sock").path
            process.environment = environment
            let output = Pipe()
            process.standardOutput = output
            process.standardError = output
            output.fileHandleForReading.readabilityHandler = { [weak self] handle in
                let bytes = handle.availableData
                guard !bytes.isEmpty else { return }
                let chunk = String(decoding: bytes, as: UTF8.self)
                Task { @MainActor [weak self] in self?.receiveServerOutput(chunk) }
            }
            process.terminationHandler = { [weak self] ended in
                Task { @MainActor [weak self] in
                    guard let self, !self.shuttingDown else { return }
                    self.showStatus("纸间的本地服务意外停止（代码 \(ended.terminationStatus)）。请退出并重新打开应用。")
                }
            }
            server = process
            try process.run()
        } catch {
            showStatus("无法启动纸间：\(error.localizedDescription)")
        }
    }

    private func receiveServerOutput(_ chunk: String) {
        serverOutput += chunk
        if serverOutput.count > 16_384 { serverOutput = String(serverOutput.suffix(8_192)) }
        guard origin == nil,
              let range = serverOutput.range(of: #"http://127\.0\.0\.1:[0-9]+"#, options: .regularExpression),
              let url = URL(string: String(serverOutput[range])) else { return }
        origin = url
        guard let cookie = HTTPCookie(properties: [.name: "zhijian", .value: uiSession,
            .domain: "127.0.0.1", .path: "/", .discard: "TRUE",
            HTTPCookiePropertyKey("HttpOnly"): "TRUE", HTTPCookiePropertyKey("SameSite"): "Strict"]) else {
            showStatus("无法初始化本地会话。")
            return
        }
        webView.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) { [weak self] in
            self?.webView.load(URLRequest(url: url))
        }
        Task { try? await syncAIKey() }
    }

    private func isLocalAppURL(_ url: URL) -> Bool {
        guard let origin else { return false }
        return url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        if url.scheme == "about" { decisionHandler(.allow); return }
        if isLocalAppURL(url) { decisionHandler(.allow); return }
        if navigationAction.navigationType == .linkActivated && ["https", "http", "mailto", "tel"].contains(url.scheme ?? "") {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url,
           ["https", "http", "mailto", "tel"].contains(url.scheme ?? ""), !isLocalAppURL(url) {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard let hostWindow = webView.window else {
            completionHandler(nil)
            return
        }

        let panel = NSOpenPanel()
        panel.title = "选择要插入的图片"
        panel.prompt = "插入"
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.allowedContentTypes = ["png", "jpg", "jpeg", "gif", "webp", "avif"].compactMap {
            UTType(filenameExtension: $0, conformingTo: .image)
        }
        panel.beginSheetModal(for: hostWindow) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, let page = message.frameInfo.request.url, isLocalAppURL(page) else {
            replyHandler(nil, "无法访问本地服务")
            return
        }
        guard let body = message.body as? [String: Any], let action = body["action"] as? String else {
            replyHandler(nil, "Invalid native message")
            return
        }
        switch action {
        case "aiKeyStatus":
            Task {
                guard let origin else { replyHandler(["configured": false], nil); return }
                do {
                    var request = URLRequest(url: origin.appendingPathComponent("api/ai/status"))
                    request.setValue("zhijian=\(uiSession)", forHTTPHeaderField: "Cookie")
                    let (data, response) = try await URLSession.shared.data(for: request)
                    guard (response as? HTTPURLResponse)?.statusCode == 200 else {
                        replyHandler(nil, "无法读取 AI 连接状态"); return
                    }
                    replyHandler(try JSONSerialization.jsonObject(with: data), nil)
                } catch { replyHandler(nil, error.localizedDescription) }
            }
        case "setAIKey":
            guard let key = body["key"] as? String, key.hasPrefix("sk-"), key.count >= 12, key.count <= 512 else {
                replyHandler(nil, "请输入有效的 DeepSeek API 密钥")
                return
            }
            let status = storeAIKey(key)
            guard status == errSecSuccess else {
                replyHandler(nil, "无法保存到 macOS 钥匙串（代码 \(status)）")
                return
            }
            Task { do { try await syncAIKey(); replyHandler(["configured": true], nil) }
                   catch { replyHandler(nil, error.localizedDescription) } }
        case "removeAIKey":
            SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: aiKeyService,
                           kSecAttrAccount: "default"] as CFDictionary)
            Task { do { let configured = try await syncAIKey(); replyHandler(["configured": configured], nil) }
                   catch { replyHandler(nil, error.localizedDescription) } }
        case "saveFile":
            guard let name = body["name"] as? String,
                  let base64 = body["base64"] as? String,
                  let data = Data(base64Encoded: base64) else {
                replyHandler(nil, "Invalid file data")
                return
            }
            let mime = body["mimeType"] as? String ?? "application/octet-stream"
            save(data: data, suggestedName: name, mimeType: mime, reply: replyHandler)
        case "exportPDF":
            guard let html = body["html"] as? String else {
                replyHandler(nil, "Missing HTML")
                return
            }
            let title = body["title"] as? String ?? "无标题"
            let requestedMargin = (body["margin"] as? NSNumber)?.doubleValue ?? 76
            let pageMargin = CGFloat(requestedMargin.isFinite ? min(120, max(40, requestedMargin)) : 76)
            exportPDF(html: html, title: title, margin: pageMargin, reply: replyHandler)
        default:
            replyHandler(nil, "Unknown action")
        }
    }

    nonisolated private static func readAIKey(service: String) -> String? {
        let query: [CFString: Any] = [kSecClass: kSecClassGenericPassword,
            kSecAttrService: service, kSecAttrAccount: "default",
            kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne]
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private func storeAIKey(_ key: String) -> OSStatus {
        let query: [CFString: Any] = [kSecClass: kSecClassGenericPassword,
            kSecAttrService: aiKeyService, kSecAttrAccount: "default"]
        let data = Data(key.utf8)
        let status = SecItemUpdate(query as CFDictionary, [kSecValueData: data] as CFDictionary)
        if status != errSecItemNotFound { return status }
        var item = query
        item[kSecValueData] = data
        item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(item as CFDictionary, nil)
    }

    @discardableResult private func syncAIKey() async throws -> Bool {
        guard let origin else { return false }
        var request = URLRequest(url: origin.appendingPathComponent("api/ai/session"))
        // A rebuilt app may trigger macOS's Keychain access dialog. Never block
        // AppKit's main actor while Security waits for that dialog to be answered.
        let service = aiKeyService
        let key = await Task.detached { Self.readAIKey(service: service) }.value
        request.httpMethod = key == nil ? "DELETE" : "POST"
        request.setValue(aiBridgeToken, forHTTPHeaderField: "X-Zhijian-Bridge")
        if let key {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: ["key": key])
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw NSError(domain: "纸间", code: 2, userInfo: [NSLocalizedDescriptionKey: "无法连接本地 AI 服务"])
        }
        return (try JSONSerialization.jsonObject(with: data) as? [String: Any])?["configured"] as? Bool ?? false
    }

    private func save(data: Data, suggestedName: String, mimeType: String,
                      reply: @escaping (Any?, String?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = URL(fileURLWithPath: suggestedName).lastPathComponent
        let extensionName = URL(fileURLWithPath: suggestedName).pathExtension
        if let type = UTType(filenameExtension: extensionName) { panel.allowedContentTypes = [type] }
        panel.canCreateDirectories = true
        panel.beginSheetModal(for: window) { result in
            guard result == .OK, let destination = panel.url else {
                reply(["success": false, "cancelled": true], nil)
                return
            }
            do {
                try data.write(to: destination, options: .atomic)
                reply(["success": true, "path": destination.path, "mimeType": mimeType], nil)
            } catch {
                reply(nil, error.localizedDescription)
            }
        }
    }

    private func exportPDF(html: String, title: String, margin: CGFloat,
                           reply: @escaping (Any?, String?) -> Void) {
        guard pdfRenderer == nil else {
            reply(nil, "另一份 PDF 正在导出，请稍候。")
            return
        }
        let panel = NSSavePanel()
        let cleanTitle = title.replacingOccurrences(of: #"[\\/:*?"<>|]"#, with: "_", options: .regularExpression)
        panel.nameFieldStringValue = (cleanTitle.isEmpty ? "无标题" : cleanTitle) + ".pdf"
        panel.allowedContentTypes = [.pdf]
        panel.canCreateDirectories = true
        panel.beginSheetModal(for: window) { [weak self] result in
            guard let self else { reply(nil, "Application closed"); return }
            guard result == .OK, let destination = panel.url else {
                reply(["success": false, "cancelled": true], nil)
                return
            }
            self.pdfRenderer = PDFRenderer(html: html, margin: margin, destination: destination) { [weak self] result in
                self?.pdfRenderer = nil
                switch result {
                case .success(let path): reply(["success": true, "path": path], nil)
                case .failure(let error): reply(nil, error.localizedDescription)
                }
            }
        }
    }
}

@MainActor
private final class PDFRenderer: NSObject, WKNavigationDelegate {
    private let webView: WKWebView
    private let destination: URL
    private let completion: (Result<String, Error>) -> Void
    private let pageWidth: CGFloat = 595.28
    private let pageHeight: CGFloat = 841.89
    private let margin: CGFloat

    init(html: String, margin: CGFloat, destination: URL, completion: @escaping (Result<String, Error>) -> Void) {
        self.margin = margin
        self.destination = destination
        self.completion = completion
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 595.28 - 2 * margin, height: 841.89 - 2 * margin))
        super.init()
        webView.navigationDelegate = self
        webView.loadHTMLString(html, baseURL: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let contentHeight = pageHeight - 2 * margin
        let prepare = """
            await Promise.all(Array.from(document.images, image => image.decode().catch(() => {})));
            const page = \(contentHeight);
            const blocks = [document.querySelector('.export-title'), ...document.querySelectorAll('.editor-body > *')].filter(Boolean);
            for (const block of blocks) {
              const rect = block.getBoundingClientRect();
              const top = rect.top + window.scrollY;
              if (rect.height > 0 && rect.height < page &&
                  Math.floor(top / page) !== Math.floor((top + rect.height - 0.5) / page)) {
                const spacer = document.createElement('div');
                spacer.style.height = `${Math.ceil(top / page) * page - top}px`;
                spacer.setAttribute('aria-hidden', 'true');
                block.before(spacer);
              }
            }
            return Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
            """
        webView.callAsyncJavaScript(prepare, arguments: [:], in: nil, in: .page) { [weak self] result in
            guard let self else { return }
            let value: Any
            do { value = try result.get() }
            catch { self.completion(.failure(error)); return }
            let height = CGFloat((value as? NSNumber)?.doubleValue ?? 0)
            guard height > 0, height <= contentHeight * 80 else {
                self.completion(.failure(self.pdfError("PDF 导出最多支持 80 页，请拆分笔记后重试。")))
                return
            }
            let configuration = WKPDFConfiguration()
            configuration.rect = CGRect(x: 0, y: 0, width: self.pageWidth - 2 * self.margin,
                                        height: max(contentHeight, height))
            webView.createPDF(configuration: configuration) { [weak self] result in
                guard let self else { return }
                do {
                    let source = try result.get()
                    let paginated = try self.paginate(source)
                    try paginated.write(to: self.destination, options: .atomic)
                    self.completion(.success(self.destination.path))
                } catch {
                    self.completion(.failure(error))
                }
            }
        }
    }

    private func paginate(_ data: Data) throws -> Data {
        guard let provider = CGDataProvider(data: data as CFData),
              let document = CGPDFDocument(provider),
              let sourcePage = document.page(at: 1) else { throw pdfError("无法读取生成的 PDF。") }
        let bounds = sourcePage.getBoxRect(.mediaBox)
        let contentHeight = pageHeight - 2 * margin
        let pageCount = Int(ceil(bounds.height / contentHeight))
        guard pageCount > 0, pageCount <= 80 else { throw pdfError("PDF 页数超出限制。") }

        let output = NSMutableData()
        guard let consumer = CGDataConsumer(data: output as CFMutableData) else {
            throw pdfError("无法创建 PDF 文件。")
        }
        var mediaBox = CGRect(x: 0, y: 0, width: pageWidth, height: pageHeight)
        guard let context = CGContext(consumer: consumer, mediaBox: &mediaBox, nil) else {
            throw pdfError("无法创建 PDF 页面。")
        }
        for index in 0..<pageCount {
            context.beginPDFPage(nil)
            context.saveGState()
            context.clip(to: CGRect(x: margin, y: margin,
                                    width: pageWidth - 2 * margin, height: contentHeight))
            context.translateBy(x: margin - bounds.minX,
                                y: margin + CGFloat(index + 1) * contentHeight - bounds.maxY)
            context.drawPDFPage(sourcePage)
            context.restoreGState()
            context.endPDFPage()
        }
        context.closePDF()
        return output as Data
    }

    private func pdfError(_ message: String) -> NSError {
        NSError(domain: "纸间", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        completion(.failure(error))
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        completion(.failure(error))
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    app.run()
}
