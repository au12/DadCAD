import MetricKit
import UIKit
import WebKit

@main final class AppDelegate: UIResponder, UIApplicationDelegate, MXMetricManagerSubscriber {
    static let record: Trace = Trace(FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("record", isDirectory: true))
    static let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
    func application(_ application: UIApplication, didFinishLaunchingWithOptions o: [UIApplication.LaunchOptionsKey: Any]?) -> Bool { AppDelegate.record.line("start \(AppDelegate.version)"); MXMetricManager.shared.add(self); return true }
    /// (how the last run ended, from the system: it comes a while after the next start)
    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        for p in payloads { for c in p.crashDiagnostics ?? [] { AppDelegate.record.wentDown("\(Trace.now()) DadCAD \(c.applicationVersion) \(c.terminationReason ?? "") signal \(c.signal ?? 0)\n" + String(decoding: c.callStackTree.jsonRepresentation().prefix(12_000), as: UTF8.self)) } }
    }
    func didReceive(_ payloads: [MXMetricPayload]) {}
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var main: WebViewController? { window?.rootViewController as? WebViewController }
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options o: UIScene.ConnectionOptions) {
        guard let s = scene as? UIWindowScene else { return }
        let w = UIWindow(windowScene: s); w.rootViewController = WebViewController(); window = w; w.makeKeyAndVisible(); main?.open(o.urlContexts)
    }
    func scene(_ scene: UIScene, openURLContexts c: Set<UIOpenURLContext>) { main?.open(c) }
}

/// One screen: the web app's own, from the app's own files. What a page can't do goes through `Bridge`.
final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, UIDocumentPickerDelegate {
    let pages = Pages(); private let trace = AppDelegate.record
    private var web: WKWebView!, bridge: Bridge!, dark = true, restarts = Restarts(), gone = false, saved: ((Bool) -> Void)?
    private let mark = UIImageView(image: UIImage(named: "Mark")) // the launch screen's, kept up under the page until the page is there
    override var preferredStatusBarStyle: UIStatusBarStyle { dark ? .lightContent : .darkContent }
    // (the first swipe up from the bottom is a pan of the part, more often than going home)
    override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge { .bottom }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(named: "Splash") // (until the page says)
        mark.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY); mark.autoresizingMask = [.flexibleTopMargin, .flexibleBottomMargin, .flexibleLeftMargin, .flexibleRightMargin]; view.addSubview(mark)
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        bridge = Bridge(app: self, vault: Vault { AppDelegate.record.line($0) }, parts: Parts(support.appendingPathComponent("parts", isDirectory: true)), trace: trace, pages: pages)
        let c = WKWebViewConfiguration()
        c.setURLSchemeHandler(pages, forURLScheme: Pages.scheme)
        c.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "dadcad")
        c.preferences.isElementFullscreenEnabled = false; c.dataDetectorTypes = []
        web = WKWebView(frame: view.bounds, configuration: c); web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.navigationDelegate = self; web.uiDelegate = self; web.isOpaque = false; web.backgroundColor = .clear; web.allowsLinkPreview = false; web.allowsBackForwardNavigationGestures = false
        web.scrollView.contentInsetAdjustmentBehavior = .never; web.scrollView.isScrollEnabled = false; web.scrollView.bounces = false; web.scrollView.delaysContentTouches = false
        #if DEBUG
        web.isInspectable = true
        #endif
        tell(); view.addSubview(web); start()
        NotificationCenter.default.addObserver(self, selector: #selector(putAway), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(back), name: UIApplication.willEnterForegroundNotification, object: nil)
    }
    @objc private func putAway() { restarts.away() }
    /// (a page that went down in the middle of a build had the screen kept on: the new one asks for that itself)
    private func start() { gone = false; restarts.started(); UIApplication.shared.isIdleTimerDisabled = false; web.load(URLRequest(url: Pages.home)) }
    /// back on screen: a page that went down meanwhile starts again now (the phone doesn't always say that it did: then it doesn't answer)
    @objc private func back() { if gone { start() } else { web.evaluateJavaScript("1") { [weak self] _, e in if let s = self, e != nil, !s.web.isLoading { s.trace.line("the page was gone"); s.start() } } } }
    /// what the page knows of the phone from its first line on. Said again when the server changes: a page that starts again goes by it
    func tell() {
        let c = web.configuration.userContentController; c.removeAllUserScripts()
        c.addUserScript(WKUserScript(source: "window.__DADCAD_HOST__ = \(info());", injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
    private func info() -> String {
        let d: [String: Any] = ["platform": "ios", "version": AppDelegate.version, "device": model(), "system": "\(UIDevice.current.systemName) \(UIDevice.current.systemVersion)", "server": bridge.serverJson]
        return String(decoding: (try? JSONSerialization.data(withJSONObject: d)) ?? Data("null".utf8), as: UTF8.self)
    }
    private func model() -> String { var u = utsname(); uname(&u); return withUnsafeBytes(of: &u.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) } }

    // ---- files opened with DadCAD: copied at once (the right to read them doesn't last), then the page is told
    func open(_ contexts: Set<UIOpenURLContext>) {
        for c in contexts where c.url.isFileURL {
            let ok = c.url.startAccessingSecurityScopedResource(); defer { if ok { c.url.stopAccessingSecurityScopedResource() } }
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true), copy = dir.appendingPathComponent(c.url.lastPathComponent)
            do { try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true); try FileManager.default.copyItem(at: c.url, to: copy); pages.opened(copy); trace.line("opened with a file") } catch { trace.line("open: \(error.localizedDescription)") }
        }
        if !contexts.isEmpty { web?.evaluateJavaScript("window.dispatchEvent(new Event('dadcad-opened'))") }
    }

    // ---- the page
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let u = a.request.url else { return decisionHandler(.cancel) }
        if u.scheme == Pages.scheme || u.scheme == "blob" || u.scheme == "about" { return decisionHandler(.allow) }
        if a.navigationType == .linkActivated { outside(u) }; decisionHandler(.cancel)
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { if let u = a.request.url { outside(u) }; return nil }
    private func outside(_ u: URL) { if ["http", "https", "mailto"].contains(u.scheme ?? "") { UIApplication.shared.open(u) } }
    /// (the phone took the page's memory back: every change is saved as it's made, so it comes back where it was)
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) {
        let again = restarts.down(); trace.line("the page went down (\(restarts.all), \(restarts.inARow) in a row)")
        if !again { ask() } else if UIApplication.shared.applicationState == .background { gone = true } else { start() }
    }
    private func ask() {
        let a = UIAlertController(title: "DadCAD keeps stopping", message: "It may need more memory than there is. Closing other apps can help.", preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Start again", style: .default) { [weak self] _ in self?.restarts.asked(); self?.start() }); show(a)
    }

    // ---- what the bridge asks for
    func bars(dark d: Bool, color: String) {
        dark = d; mark.removeFromSuperview(); overrideUserInterfaceStyle = d ? .dark : .light
        if let n = Int(color.dropFirst(), radix: 16) { view.backgroundColor = UIColor(red: CGFloat(n >> 16 & 255) / 255, green: CGFloat(n >> 8 & 255) / 255, blue: CGFloat(n & 255) / 255, alpha: 1) }
        setNeedsStatusBarAppearanceUpdate()
    }
    private func show(_ v: UIViewController) { var top: UIViewController = self; while let p = top.presentedViewController { top = p }; top.present(v, animated: true) }
    func share(_ items: [Any]) {
        let s = UIActivityViewController(activityItems: items, applicationActivities: nil)
        s.popoverPresentationController?.sourceView = view; s.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1); s.popoverPresentationController?.permittedArrowDirections = []
        show(s)
    }
    func save(_ f: URL, _ done: @escaping (Bool) -> Void) { saved?(false); saved = done; let p = UIDocumentPickerViewController(forExporting: [f], asCopy: true); p.delegate = self; show(p) }
    func documentPicker(_ c: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { saved?(!urls.isEmpty); saved = nil }
    func documentPickerWasCancelled(_ c: UIDocumentPickerViewController) { saved?(false); saved = nil }
    func state() -> [String: Any] {
        let free = (try? URL(fileURLWithPath: NSHomeDirectory()).resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage) ?? 0
        return ["version": AppDelegate.version, "phone": model(), "ios": UIDevice.current.systemVersion, "restarts": restarts.all, "free_mb": Int(free >> 20)]
    }
}
