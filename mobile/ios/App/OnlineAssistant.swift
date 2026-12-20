import SwiftUI
import UIKit

// 设置和提问共用原生表单。每次在线提问仍需核对原文、服务和模型。
// 只在设置中主动保存到钥匙串。WebView 和 Rust 都拿不到密钥。禁止跨地址重定向。
private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) { completionHandler(nil) }
}

private struct Excerpt: Decodable {
    let title: String
    let text: String
}

private struct OnlineSheet: View {
    let excerpts: [Excerpt]
    let prompt: String
    let finish: (String?) -> Void
    @State private var profile = AIProfile.load() ?? AIProfile()
    @State private var stored = AIProfile.load() != nil
    @State private var error = ""
    @State private var sending = false
    @State private var task: Task<Void, Never>?
    @State private var importing = false
    @State private var imported = false
    @State private var deleting = false
    @State private var replacing = false
    private var settings: Bool { prompt.isEmpty }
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
                Text("可取消并继续离线查找，或在下方填写本次使用的模型。")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            Text(planning ? "请 AI 建议下一步查什么。新找到的原文不会自动发送。" : "请 AI 根据所选原文回答问题。")
        } header: { Text("接收方与用途") }
        Section("将发送的内容 · "+String(count)+" 段原文") {
            ForEach(excerpts.indices, id: \.self) { i in
                if planning && i == 0 {
                    DisclosureGroup("查看完整工具说明") { Text(excerpts[i].text).font(.footnote) }
                } else {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(excerpts[i].title).font(.subheadline.bold())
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
                        SecureField("输入密钥", text: $profile.key).accessibilityLabel("服务密钥")
                    }
                } header: {
                    Text(imported ? "已读取，请核对网址和模型" : "在线模型")
                } footer: {
                    Text(
                        settings
                            ? "密钥保存在本机钥匙串。更换网址后需重新填写密钥。"
                            : "本次修改不会保存。请核对接收方和下方文字，确认后才会发送。")
                }
                .textInputAutocapitalization(.never).autocorrectionDisabled().disabled(sending)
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
            .navigationTitle(settings ? "AI 设置" : (excerpts.first?.title == "本地检索工具说明" ? "AI 补查预览" : "在线回答预览")).navigationBarTitleDisplayMode(.inline)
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
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            let request = try selected.request(prompt: prompt, instructions: modelInstructions(prompt))
            let (bytes, response) = try await session.bytes(for: request)
            guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode)
            else { throw URLError(.badServerResponse) }
            var data = Data()
            for try await byte in bytes {
                guard data.count < 1024 * 1024 else { throw URLError(.dataLengthExceedsMaximum) }
                data.append(byte)
            }
            let answer = try selected.answer(data)
            if !Task.isCancelled { finish(answer) }
        } catch { self.error = "未收到回答，请检查网址、模型名称、密钥和网络后重试。" }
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

@_cdecl("magpie_online_preview")
func onlinePreview(
    _ input: UnsafePointer<CChar>, _ ticket: UInt,
    _ finish: @escaping @convention(c) (UInt, UnsafePointer<CChar>?) -> Void
) {
    let prompt = String(cString: input)
    Task { @MainActor in
        guard let rows = try? JSONDecoder().decode([Excerpt].self, from: Data(prompt.utf8)),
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
