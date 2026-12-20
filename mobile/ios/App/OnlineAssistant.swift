import SwiftUI
import UIKit

// 手动预览与自动调用共用同一套请求校验和发送逻辑。自动调用只读取已保存的配置。
// 只在设置中主动保存到钥匙串。WebView 和 Rust 都拿不到密钥。禁止跨地址重定向。
private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) { completionHandler(nil) }
}

private struct OnlineSheet: View {
    let excerpts: [Excerpt]
    let prompt: String
    let finish: (String?) -> Void
    @State private var profile: AIProfile

    init(excerpts: [Excerpt], prompt: String, finish: @escaping (String?) -> Void) {
        self.excerpts = excerpts
        self.prompt = prompt
        self.finish = finish
        let saved = AIProfile.load() ?? AIProfile()
        _profile = State(initialValue: saved.selecting(AIWork.detect(excerpts)))
    }
    @State private var stored = AIProfile.load() != nil
    @State private var error = ""
    @State private var sending = false
    @State private var task: Task<Void, Never>?
    @State private var importing = false
    @State private var imported = false
    @State private var deleting = false
    @State private var replacing = false
    private var settings: Bool { prompt.isEmpty }
    private var organizing: Bool { captureTask(excerpts) }
    private var photo: String? { organizing ? excerpts.last?.image : nil }
    private var planning: Bool { excerpts.first?.title == "本地检索工具说明" }

    // 先核对接收方、用途和用户材料。完整工具说明仍可查看，发送内容和顺序保持不变。
    @ViewBuilder private var preview: some View {
        let count = excerpts.filter { $0.title.hasPrefix("[") }.count
        Section {
            if let url = profile.destination {
                Text(url.host ?? url.absoluteString).bold()
                Text(profile.model).font(.subheadline).foregroundStyle(.secondary)
            } else {
                Text("尚未配置在线 AI").bold()
                Text("可取消并保留原内容，或在下方填写本次使用的模型。")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            if organizing {
                Text(photo == nil ? "仅发送下方文字和整理要求，不发送原始录音。" : "仅发送下方图片和整理要求，请使用支持看图的模型。")
            } else {
                Text(planning ? "请 AI 建议下一步查什么。新找到的原文不会自动发送。" : "请 AI 根据所选原文回答问题。")
            }
        } header: { Text("接收方与用途") }
        Section(organizing ? "将发送的内容" : "将发送的内容 · "+String(count)+" 段原文") {
            ForEach(excerpts.indices, id: \.self) { i in
                if (planning || organizing) && i == 0 {
                    DisclosureGroup(organizing ? "查看整理要求" : "查看完整工具说明") { Text(excerpts[i].text).font(.footnote) }
                } else {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(excerpts[i].title).font(.subheadline.bold())
                        if let photo, let data = Data(base64Encoded: String(photo.dropFirst("data:image/jpeg;base64,".count))),
                           let image = UIImage(data: data) {
                            Image(uiImage: image).resizable().scaledToFit().accessibilityLabel("将发送的图片")
                        }
                        Text(excerpts[i].text).font(.body)
                    }
                }
            }
        }
    }

    private func save() {
        if profile.save() { Haptic.success.play(); finish(nil) } else { error = "未能保存到本机钥匙串，请检查设置后重试。" }
    }

    var body: some View {
        NavigationStack {
            Form {
                if !settings { preview }
                if settings {
                    Section {
                        Button { Haptic.tap.play(); importing = true } label: {
                            Label("从电脑扫码导入", systemImage: "qrcode.viewfinder")
                        }
                    } footer: {
                        Text("在电脑的模型设置里展开服务，点「导入到 iPhone」。导入后手机可独立使用。")
                    }
                }
                Section {
                    if settings {
                        Button("恢复 OpenAI 默认设置") {
                            profile = AIProfile()
                            imported = false
                        }
                    }
                    Picker(
                        "连接方式",
                        selection: Binding(
                            get: { profile.form },
                            set: { form in
                                profile.form = form
                                let suffix = form == "chat" ? "/responses" : "/chat/completions"
                                if profile.address.hasSuffix(suffix) {
                                    profile.address =
                                        String(profile.address.dropLast(suffix.count))
                                        + (form == "chat" ? "/chat/completions" : "/responses")
                                }
                            })
                    ) {
                        Text("Responses").tag("responses")
                        Text("Chat Completions").tag("chat")
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text("服务网址").font(.subheadline).foregroundStyle(.secondary)
                        TextField(
                            "填写完整的 HTTPS 网址",
                            text: Binding(
                                get: { profile.address },
                                set: { address in
                                    if profile.address != address {
                                        profile.key = ""
                                        profile.assignments = nil
                                        profile.backgroundIndex = nil
                                        profile.lightweight = nil
                                        imported = false
                                    }
                                    profile.address = address
                                }
                            ),
                            axis: .vertical
                        )
                        .keyboardType(.URL).textContentType(.URL).accessibilityLabel("服务网址")
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text("模型名称").font(.subheadline).foregroundStyle(.secondary)
                        TextField("输入模型名称", text: $profile.model).accessibilityLabel("模型名称")
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text("服务密钥").font(.subheadline).foregroundStyle(.secondary)
                        SecureField("输入密钥", text: Binding(get: { profile.key }, set: { value in
                            if profile.key != value { profile.backgroundIndex = nil }
                            profile.key = value
                        })).accessibilityLabel("服务密钥")
                    }
                } header: {
                    Text(imported ? "已读取，请核对网址和模型" : "在线模型")
                } footer: {
                    Text(
                        settings
                            ? "密钥保存在本机钥匙串。打开下方的模型选择页会从此服务获取模型列表，不发送笔记。"
                            : "本次修改不会保存。请核对接收方和下方文字，确认后才会发送。")
                }
                .textInputAutocapitalization(.never).autocorrectionDisabled().disabled(sending)
                if settings {
                    Section {
                        NavigationLink {
                            ModelChoices(profile: $profile)
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("按功能选择模型")
                                Text("轻量备用模型 · " + (profile.lightweight ?? "未设置"))
                                    .font(.footnote).foregroundStyle(.secondary)
                            }
                        }.disabled(profile.destination == nil)
                    } footer: {
                        Text("填好服务和密钥后，可为每项功能选择模型。关闭「使用在线 AI」后只在本机处理。")
                    }
                }
                Section {
                    if !error.isEmpty { Text(error).foregroundStyle(.red) }
                    if settings {
                        if profile.destination == nil && !profile.key.isEmpty {
                            Text("请检查服务网址、模型名称和密钥，密钥不能含有空格。").foregroundStyle(.secondary)
                        }
                        if stored { Button("删除本机配置", role: .destructive) { deleting = true } }
                    } else {
                        Button(sending ? "正在生成…" : "确认发送给 " + (profile.destination?.host ?? "所选服务")) {
                            guard profile.destination != nil else { return }
                            Haptic.tap.play()
                            sending = true
                            error = ""
                            task = Task { await send(profile) }
                        }
                        .disabled(sending || profile.destination == nil)
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .sheet(isPresented: $importing) {
                AIImport { incoming in
                    profile = incoming
                    imported = true
                    error = ""
                }
            }
            .alert("替换手机上已保存的配置？", isPresented: $replacing) {
                Button("替换", role: .destructive) { save() }
                Button("取消", role: .cancel) {}
            }
            .alert("删除手机上的模型和密钥？", isPresented: $deleting) {
                Button("删除", role: .destructive) {
                    if AIProfile.remove() { finish(nil) } else { error = "删除失败，请重试。" }
                }
                Button("取消", role: .cancel) {}
            }
            .navigationTitle(settings ? "AI 设置" : (organizing ? "在线整理预览" : (planning ? "AI 补查预览" : "在线回答预览"))).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if settings {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("保存") {
                            if stored { replacing = true } else { save() }
                        }
                        .accessibilityLabel("保存到本机")
                        .disabled(profile.destination == nil)
                    }
                }
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") {
                        task?.cancel()
                        finish(nil)
                    }
                }
            }
        }.interactiveDismissDisabled()
    }

    @MainActor private func send(_ selected: AIProfile) async {
        defer { sending = false }
        do {
            let answer = try await requestAnswer(selected, prompt: prompt, excerpts: excerpts)
            if !Task.isCancelled { finish(answer) }
        } catch {
            self.error = photo == nil ? "未收到回答，请检查网址、模型名称、密钥和网络后重试。" : "图片未能分析，请检查网络并确认模型支持看图。"
        }
    }
}

private func requestAnswer(_ selected: AIProfile, prompt: String, excerpts: [Excerpt]) async throws -> String {
    if AIWork.detect(excerpts) == .research {
        let instructions = excerpts[0].text.split(separator: "\n", maxSplits: 1).last.map(String.init) ?? ""
        let material = excerpts.dropFirst().map { ["title": $0.title, "text": $0.text] }
        let data = try JSONSerialization.data(withJSONObject: material)
        let request = try selected.request(prompt: String(decoding: data, as: UTF8.self), instructions: instructions, outputLimit: 16_384)
        return try selected.answer(try await responseData(request, limit: 1024 * 1024))
    }
    let organizing = captureTask(excerpts)
    let photo = organizing ? excerpts.last?.image : nil
    let request = try selected.request(
        prompt: organizing ? excerpts[1].text : prompt,
        instructions: organizing ? excerpts[0].text : modelInstructions(prompt), image: photo)
    return try selected.answer(try await responseData(request, limit: 1024 * 1024))
}

func responseData(_ request: URLRequest, limit: Int) async throws -> Data {
    let config = URLSessionConfiguration.ephemeral
    config.urlCache = nil
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    defer { session.invalidateAndCancel() }
    let (bytes, response) = try await session.bytes(for: request)
    guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    if http.statusCode == 413 { throw URLError(.dataLengthExceedsMaximum) }
    if http.statusCode == 400 {
        var detail = Data()
        for try await byte in bytes {
            if detail.count >= 8192 { break }
            detail.append(byte)
        }
        if String(decoding: detail, as: UTF8.self).contains("context_length_exceeded") {
            throw URLError(.dataLengthExceedsMaximum)
        }
    }
    guard (200...299).contains(http.statusCode) else { throw URLError(.badServerResponse) }
    var data = Data()
    for try await byte in bytes {
        guard data.count < limit else { throw URLError(.dataLengthExceedsMaximum) }
        data.append(byte)
    }
    return data
}

// 只传路由所需的开关。实际请求按原文类型重新选择模型，不接受网页指定的密钥或地址。
@_cdecl("magpie_online_policy")
func onlinePolicy(_ ticket: UInt, _ finish: @convention(c) (UInt, UnsafePointer<CChar>?) -> Void) {
    guard let profile = AIProfile.load(), profile.destination != nil else { finish(ticket, nil); return }
    let policy: [String: Any] = [
        "research": profile.selectedModel(for: .research) ?? "",
        "recipient": profile.researchRecipient,
        "overrides": AIWork.allCases.filter { profile.assignments?[$0.rawValue]?.isEmpty == false }.map(\.rawValue),
        "index": profile.selectedModel(for: .index) != nil,
        "backgroundIndex": profile.backgroundIndex == true,
    ]
    guard let data = try? JSONSerialization.data(withJSONObject: policy) else { finish(ticket, nil); return }
    String(decoding: data, as: UTF8.self).withCString { finish(ticket, $0) }
}

@_cdecl("magpie_online_generate")
func onlineGenerate(
    _ input: UnsafePointer<CChar>, _ ticket: UInt,
    _ finish: @escaping @convention(c) (UInt, UnsafePointer<CChar>?) -> Void
) {
    let prompt = String(cString: input)
    Task { @MainActor in
        guard let rows = try? JSONDecoder().decode([Excerpt].self, from: Data(prompt.utf8)),
              validPreview(rows, bytes: prompt.utf8.count), let work = AIWork.detect(rows),
              let profile = AIProfile.load(), profile.destination != nil,
              allowsAutomaticRequest(rows, profile: profile)
        else { finish(ticket, nil); return }
        do {
            let answer = try await requestAnswer(profile.selecting(work), prompt: prompt, excerpts: rows)
            answer.withCString { finish(ticket, $0) }
        } catch URLError.dataLengthExceedsMaximum where work == .research {
            "context_length_exceeded".withCString { finish(ticket, $0) }
        } catch { finish(ticket, nil) }
    }
}

// 完成和取消可能在同一时刻到达。只允许一次回调释放 Rust 交给这里的发送端。
@MainActor private final class Completion {
    weak var sheet: UIViewController?
    var callback: ((String?) -> Void)?
    func call(_ value: String?) {
        guard let callback else { return }
        self.callback = nil
        sheet?.dismiss(animated: true)
        callback(value)
    }
}

// 只允许整理请求附带一张能实际预览的 JPEG，问答的文字上限保持不变。
@MainActor private func validPreview(_ rows: [Excerpt], bytes: Int) -> Bool {
    guard let image = rows.last?.image else {
        let research = AIWork.detect(rows) == .research && (2...13).contains(rows.count)
        return (research || bytes <= 24_000) && !rows.contains { $0.image != nil }
    }
    let prefix = "data:image/jpeg;base64,"
    guard captureTask(rows), rows[0].image == nil, bytes - image.utf8.count <= 24_000,
          image.hasPrefix(prefix), let data = Data(base64Encoded: String(image.dropFirst(prefix.count))),
          data.starts(with: [0xff, 0xd8, 0xff]), let photo = UIImage(data: data),
          max(photo.size.width, photo.size.height) <= 1280 else { return false }
    return true
}

@_cdecl("magpie_online_preview")
func onlinePreview(
    _ input: UnsafePointer<CChar>, _ ticket: UInt,
    _ finish: @escaping @convention(c) (UInt, UnsafePointer<CChar>?) -> Void
) {
    let prompt = String(cString: input)
    Task { @MainActor in
        guard let rows = try? JSONDecoder().decode([Excerpt].self, from: Data(prompt.utf8)),
            validPreview(rows, bytes: prompt.utf8.count),
            let root = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive })?.keyWindow?.rootViewController,
            root.presentedViewController == nil
        else {
            finish(ticket, nil)
            return
        }
        let result = Completion()
        result.callback = { text in
            if let text { text.withCString { finish(ticket, $0) } } else { finish(ticket, nil) }
        }
        let sheet = UIHostingController(rootView: OnlineSheet(excerpts: rows, prompt: prompt, finish: result.call))
        result.sheet = sheet
        root.present(sheet, animated: true)
    }
}

@_cdecl("magpie_ai_settings")
func magpieAISettings() {
    Task { @MainActor in
        guard
            let root = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive })?.keyWindow?.rootViewController,
            root.presentedViewController == nil
        else { return }
        let sheet = UIHostingController(
            rootView: OnlineSheet(excerpts: [], prompt: "") { [weak root] _ in
                root?.dismiss(animated: true)
            })
        root.present(sheet, animated: true)
    }
}

// 检索地址由 Rust 白名单构造。沿用无 Cookie、无重定向、限制响应长度的会话。
@_cdecl("magpie_recent_work")
func recentWork(_ pointer: UnsafePointer<CChar>, _ ticket: UInt,
                _ finish: @escaping @convention(c) (UInt, UnsafePointer<CChar>?) -> Void) {
    guard let url = URL(string: String(cString: pointer)), url.scheme == "https",
          ["api.crossref.org", "api.github.com", "hn.algolia.com"].contains(url.host ?? "")
    else { finish(ticket, nil); return }
    Task {
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.setValue("MagpieClip/1.0", forHTTPHeaderField: "User-Agent")
        guard let bytes = try? await responseData(request, limit: 1_500_000) else { finish(ticket, nil); return }
        String(decoding: bytes, as: UTF8.self).withCString { finish(ticket, $0) }
    }
}
