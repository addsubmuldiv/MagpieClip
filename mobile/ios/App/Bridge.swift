import AppIntents
import UIKit
import ImageIO

// 网页和原生表单共用轻触、选中和成功三种触感。避免重复回调或连点时叠加。
@MainActor enum Haptic: UInt8 {
    case tap, selection, success
    private static var last = -Double.infinity

    func play() {
        let now = ProcessInfo.processInfo.systemUptime
        guard UIApplication.shared.applicationState == .active, now - Self.last >= 0.08,
              let window = activeWindow() else { return }
        Self.last = now
        if #available(iOS 17.5, *) {
            switch self {
            case .tap: UIImpactFeedbackGenerator(style: .light, view: window).impactOccurred()
            case .selection: UISelectionFeedbackGenerator(view: window).selectionChanged()
            case .success: UINotificationFeedbackGenerator(view: window).notificationOccurred(.success)
            }
        } else {
            switch self {
            case .tap: UIImpactFeedbackGenerator(style: .light).impactOccurred()
            case .selection: UISelectionFeedbackGenerator().selectionChanged()
            case .success: UINotificationFeedbackGenerator().notificationOccurred(.success)
            }
        }
    }
}

@MainActor @_cdecl("magpie_haptic")
func magpieHaptic(_ kind: UInt8) {
    Haptic(rawValue: kind)?.play()
}

// 只看屏幕键盘实际占用的高度，不根据外设推断输入方式。
@MainActor @_cdecl("magpie_quick_keyboard")
func quickKeyboard() -> UInt8 {
    guard let root = presentationRoot(), root.presentedViewController == nil,
          UIApplication.shared.applicationState == .active else { return 0 }
    return root.view.keyboardLayoutGuide.layoutFrame.height > 120 ? 0 : 1
}

// WebView 的主题同时应用到系统键盘和原生录音、模型设置等表单。跟随系统时清除覆盖。
@_cdecl("magpie_appearance")
func magpieAppearance(_ mode: UInt8) {
    Task { @MainActor in
        let style: UIUserInterfaceStyle = mode == 1 ? .light : mode == 2 ? .dark : .unspecified
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
            scene.keyWindow?.overrideUserInterfaceStyle = style
        }
    }
}

// 来源扩展和主应用只共享交接区。模拟器也用真实 App Group，不猜测容器路径。
@_cdecl("magpie_share_dir")
func shareDirectory() -> UnsafeMutablePointer<CChar>? {
    guard let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.app.magpieclip.mobile") else { return nil }
    return strdup(url.appendingPathComponent("Incoming").path)
}

// 以缩略图解码控制大图的峰值内存，并在生成兼容副本时应用照片方向。
@_cdecl("magpie_make_jpeg")
func makeJPEG(_ src: UnsafePointer<CChar>, _ dst: UnsafePointer<CChar>) -> Bool {
    autoreleasepool {
        let file = URL(fileURLWithPath: String(cString: src))
        let image: CGImageSource
        if let source = CGImageSourceCreateWithURL(file as CFURL, nil), CGImageSourceGetCount(source) > 0 {
            image = source
        } else {
            // 有的来源只提供 public.image，文件实际是系统归档的 UIImage。
            // 旧清单也要能恢复。只允许 UIImage 安全解档，绝不加载任意对象。
            guard let data = try? Data(contentsOf: file, options: .mappedIfSafe),
                  data.starts(with: "bplist00".utf8),
                  let photo = try? NSKeyedUnarchiver.unarchivedObject(ofClass: UIImage.self, from: data),
                  let png = photo.pngData(),
                  let source = CGImageSourceCreateWithData(png as CFData, nil) else { return false }
            image = source
        }
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                       kCGImageSourceCreateThumbnailWithTransform: true,
                       kCGImageSourceThumbnailMaxPixelSize: 2560] as CFDictionary
        guard let thumb = CGImageSourceCreateThumbnailAtIndex(image, 0, options) else { return false }
        for quality in [0.9, 0.75, 0.55, 0.35] {
            guard let bytes = UIImage(cgImage: thumb).jpegData(compressionQuality: quality),
                  bytes.count <= 3 * 1024 * 1024 else { continue }
            do {
                try bytes.write(to: URL(fileURLWithPath: String(cString: dst)), options: .atomic)
                return true
            } catch { return false }
        }
        return false
    }
}

private let quickKey = "magpie.quick.capture"
struct QuickCapture: AppIntent {
    static var title: LocalizedStringResource = "快速记录"
    static var openAppWhenRun: Bool = true
    func perform() async throws -> some IntentResult {
        UserDefaults.standard.set(true, forKey: quickKey)
        magpie_signal_quick()
        return .result()
    }
}

struct VoiceCaptureIntent: AppIntent {
    static var title: LocalizedStringResource = "语音记录"
    static var openAppWhenRun: Bool = true
    func perform() async throws -> some IntentResult {
        UserDefaults.standard.set(2, forKey: quickKey)
        magpie_signal_quick()
        return .result()
    }
}

struct CaptureShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: VoiceCaptureIntent(), phrases: ["用 \(.applicationName) 语音记录"],
                    shortTitle: "语音记录", systemImageName: "mic")
        AppShortcut(intent: QuickCapture(), phrases: ["用 \(.applicationName) 记录想法"],
                    shortTitle: "快速记录", systemImageName: "square.and.pencil")
    }
}

@_cdecl("magpie_quick_entry")
func quickEntry() -> UInt8 {
    let defaults = UserDefaults.standard
    let mode = defaults.integer(forKey: quickKey)
    defaults.removeObject(forKey: quickKey)
    return UInt8(clamping: mode)
}

// 打开、复制、分享都由用户点击触发。只让系统处理普通网页，避免激活其他应用的自定义指令。
@_cdecl("magpie_source_action")
func sourceAction(
    _ input: UnsafePointer<CChar>, _ action: UInt8, _ ticket: UInt,
    _ finish: @escaping @convention(c) (UInt, Bool) -> Void
) {
    let value = String(cString: input)
    Task { @MainActor in
        guard let url = URL(string: value), let scheme = url.scheme?.lowercased(),
              ["https", "http"].contains(scheme), url.host?.isEmpty == false,
              url.user == nil, url.password == nil else { finish(ticket, false); return }
        switch action {
        case 0:
            let opened = await UIApplication.shared.open(url)
            finish(ticket, opened)
        case 1:
            UIPasteboard.general.string = value
            finish(ticket, true)
        case 2:
            guard let root = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive })?.keyWindow?.rootViewController,
                  root.presentedViewController == nil else { finish(ticket, false); return }
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = root.view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: root.view.bounds.midX, y: root.view.bounds.maxY - 48, width: 1, height: 1)
            root.present(sheet, animated: true)
            finish(ticket, true)
        default:
            finish(ticket, false)
        }
    }
}

import UserNotifications
import BackgroundTasks

// iOS 决定唤醒时间。冷启动时网页晚于系统回调就绪，因此也保留本轮编号供页面主动获取。
private let scheduleID = "app.magpieclip.mobile.research"
@MainActor private enum ScheduleWake {
    static var task: BGTask?
    static var generation = ""
    static var leases = [String: UIBackgroundTaskIdentifier]()
    static func finishLease(_ id: String) {
        guard let lease = leases.removeValue(forKey: id), lease != .invalid else { return }
        UIApplication.shared.endBackgroundTask(lease)
    }
    @discardableResult static func submit() -> Bool {
        let request = BGProcessingTaskRequest(identifier: scheduleID)
        request.requiresNetworkConnectivity = true
        request.requiresExternalPower = false
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        do {
            try BGTaskScheduler.shared.submit(request)
            return true
        } catch { return false }
    }
    static func stop(_ id: String, success: Bool) {
        guard let current = task, generation == id else { return }
        task = nil
        generation = ""
        if !success { magpie_schedule_wake(true) }
        current.setTaskCompleted(success: success)
    }
    static func start(_ work: BGTask) {
        guard UserDefaults.standard.bool(forKey: scheduleID) else {
            work.setTaskCompleted(success: true)
            return
        }
        submit()
        let id = UUID().uuidString
        task = work
        generation = id
        work.expirationHandler = { Task { @MainActor in stop(id, success: false) } }
        magpie_schedule_wake(false)
    }
}

// 通知只携带本机任务编号。冷启动时先暂存点击，等知识库加载完成后再打开报告。
private final class ReportNotifications: NSObject, UNUserNotificationCenterDelegate {
    static let shared = ReportNotifications()
    @MainActor var selected: String?
    @MainActor var lease = UIBackgroundTaskIdentifier.invalid

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let id = response.notification.request.identifier
        DispatchQueue.main.async {
            if id.hasPrefix("research.") { self.selected = String(id.dropFirst(9)) }
            completionHandler()
        }
    }

    @MainActor func end() {
        guard lease != .invalid else { return }
        UIApplication.shared.endBackgroundTask(lease)
        lease = .invalid
    }
}

@_cdecl("magpie_reports_setup")
func setupReports() {
    UNUserNotificationCenter.current().delegate = ReportNotifications.shared
    BGTaskScheduler.shared.register(forTaskWithIdentifier: scheduleID, using: .main) { work in
        Task { @MainActor in ScheduleWake.start(work) }
    }
}

@_cdecl("magpie_research_event")
func researchEvent(_ action: UnsafePointer<CChar>, _ id: UnsafePointer<CChar>, _ ticket: UInt,
                   _ finish: @escaping @convention(c) (UInt, UnsafePointer<CChar>?) -> Void) {
    let event = String(cString: action), record = String(cString: id)
    Task { @MainActor in
        let center = UNUserNotificationCenter.current(), reports = ReportNotifications.shared
        switch event {
        case "enableSchedule":
            UserDefaults.standard.set(true, forKey: scheduleID)
            ScheduleWake.submit()
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
        case "disableSchedule":
            UserDefaults.standard.removeObject(forKey: scheduleID)
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: scheduleID)
            ScheduleWake.stop(ScheduleWake.generation, success: false)
        case "scheduleBegin":
            guard !record.isEmpty, ScheduleWake.leases[record] == nil else { break }
            ScheduleWake.leases[record] = UIApplication.shared.beginBackgroundTask(withName: "项目定时研究") {
                ScheduleWake.finishLease(record)
                magpie_schedule_wake(true)
            }
        case "scheduleEnd": ScheduleWake.finishLease(record)
        case "checkSchedule":
            guard UserDefaults.standard.bool(forKey: scheduleID) else { break }
            let pending = await BGTaskScheduler.shared.pendingTaskRequests()
            if UserDefaults.standard.bool(forKey: scheduleID),
               !pending.contains(where: { $0.identifier == scheduleID }) {
                ScheduleWake.submit()
            }
        case "scheduleWake":
            if ScheduleWake.task != nil {
                ScheduleWake.generation.withCString { finish(ticket, $0) }
                return
            }
        case "scheduleFinished": ScheduleWake.stop(record, success: true)
        case "begin":
            reports.end()
            reports.lease = UIApplication.shared.beginBackgroundTask(withName: "深度研究") { reports.end() }
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
        case "end": reports.end()
        case "open":
            if let selected = reports.selected {
                reports.selected = nil
                selected.withCString { finish(ticket, $0) }
                return
            }
        case "done":
            let content = UNMutableNotificationContent()
            content.title = "深度研究已完成"
            content.body = "轻点查看研究报告和参考资料。"
            content.sound = .default
            try? await center.add(UNNotificationRequest(identifier: "research." + record, content: content, trigger: nil))
        default: break
        }
        finish(ticket, nil)
    }
}
