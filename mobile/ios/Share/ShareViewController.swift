import SwiftUI
import UIKit
import UniformTypeIdentifiers

// 分享扩展没有知识库、网络或凭据。临时 URL 只在 provider 的回调内有效。
// 先逐张复制到隐藏暂存目录，用户确认后在同一卷改名，主应用只读取已发布目录。
private struct Receipt: Encodable {
    let id = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    let created = Date().ISO8601Format(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    var title = ""
    var body = ""
    var source = ""
    var note = ""
    var count = 0
}

private enum ReadError: Error { case unavailable }

private func copyImage(_ provider: NSItemProvider, to dest: URL) async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
        // 优先请求实际格式。请求通用 public.image 可能拿到 UIImage 归档。
        let type = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
            .first { $0 != .image && $0.conforms(to: .image) } ?? .image
        provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
            do {
                guard let url else { throw error ?? ReadError.unavailable }
                let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
                guard size > 0 && size <= 40 * 1024 * 1024 else { throw ReadError.unavailable }
                try FileManager.default.copyItem(at: url, to: dest)
                continuation.resume()
            } catch { continuation.resume(throwing: error) }
        }
    }
}

@MainActor private final class ShareModel: ObservableObject {
    @Published var receipt = Receipt()
    @Published var ready = false
    @Published var message = ""
    @Published var saving = false
    private var staging: URL?
    private weak var context: NSExtensionContext?
    private let fm = FileManager.default

    func load(_ context: NSExtensionContext) async {
        self.context = context
        if let staging { try? fm.removeItem(at: staging) }
        var item = Receipt()
        message = ""
        do {
            guard let group = fm.containerURL(forSecurityApplicationGroupIdentifier: "group.app.magpieclip.mobile")
            else { throw ReadError.unavailable }
            let temp = group.appendingPathComponent("Incoming/.loading-" + item.id)
            staging = temp
            try fm.createDirectory(at: temp, withIntermediateDirectories: true)
            var text: [String] = []
            for input in context.inputItems.compactMap({ $0 as? NSExtensionItem }) {
                if item.title.isEmpty { item.title = input.attributedTitle?.string ?? "" }
                if let content = input.attributedContentText?.string { text.append(content) }
                for provider in input.attachments ?? [] {
                    if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                        guard item.count < 8 else { throw ReadError.unavailable }
                        try await copyImage(provider, to: temp.appendingPathComponent("\(item.count).bin"))
                        item.count += 1
                    } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                        let data = try await provider.loadItem(forTypeIdentifier: UTType.url.identifier)
                        guard let url = data as? URL, !url.isFileURL else { throw ReadError.unavailable }
                        if !item.source.isEmpty { text.append(item.source) }
                        item.source = url.absoluteString
                    } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                        let value = try await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier)
                        guard let content = value as? String else { throw ReadError.unavailable }
                        if !text.contains(content) { text.append(content) }
                    } else { throw ReadError.unavailable }
                }
            }
            item.body = text.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !item.body.isEmpty || !item.source.isEmpty || item.count > 0 else { throw ReadError.unavailable }
            receipt = item
            ready = true
        } catch { message = "未保存。请检查分享内容和剩余空间，最多选 8 张图片，每张不超过 40 MB。" }
    }

    func retry() async {
        if let context { await load(context) }
    }

    func cancel() {
        if let staging { try? fm.removeItem(at: staging) }
        context?.cancelRequest(withError: CocoaError(.userCancelled))
    }

    func save() {
        guard ready, !saving, let staging else { return }
        saving = true
        do {
            let data = try JSONEncoder().encode(receipt)
            guard data.count <= 1024 * 1024 else { throw ReadError.unavailable }
            try data.write(to: staging.appendingPathComponent("manifest.json"), options: .atomic)
            try fm.moveItem(at: staging, to: staging.deletingLastPathComponent().appendingPathComponent(receipt.id))
            self.staging = nil
            message = "已收进本机"
            context?.completeRequest(returningItems: nil)
        } catch {
            saving = false
            message = "未保存。请检查内容长度和本机剩余空间后重试。"
        }
    }
}

private struct ShareSheet: View {
    @ObservedObject var model: ShareModel
    var body: some View {
        NavigationStack {
            Form {
                if model.ready {
                    Section {
                        if !model.receipt.title.isEmpty { Text(model.receipt.title).bold() }
                        if !model.receipt.body.isEmpty { Text(model.receipt.body).lineLimit(5) }
                        if !model.receipt.source.isEmpty {
                            Text(model.receipt.source).lineLimit(2).foregroundStyle(.secondary)
                        }
                        if model.receipt.count > 0 { Label("\(model.receipt.count) 张图片", systemImage: "photo") }
                    }
                    TextField("写下你的想法（可选）", text: $model.receipt.note, axis: .vertical)
                    Label("仅存本机", systemImage: "lock")
                } else if model.message.isEmpty { ProgressView("正在读取…") }
                if !model.message.isEmpty {
                    Text(model.message)
                    if !model.ready { Button("重试") { Task { await model.retry() } } }
                }
            }
            .navigationTitle("存入 MagpieClip")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { model.cancel() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") { model.save() }.disabled(!model.ready || model.saving)
                }
            }
        }
    }
}

final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        guard let context = extensionContext else { return }
        let model = ShareModel()
        let host = UIHostingController(rootView: ShareSheet(model: model))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        Task { await model.load(context) }
    }
}
