import SwiftUI

// 仅在用户打开分配页时获取目录。密钥留在原生面板，列表只在本次编辑中共用。
struct ModelChoices: View {
    @Binding var profile: AIProfile
    @State private var names: [String] = []
    @State private var status = ""
    @State private var refresh = 0
    @State private var choosingPreset = false

    private func choice(_ label: String, _ selection: Binding<String>, inherited: String? = nil) -> some View {
        NavigationLink {
            ModelPicker(label: label, selection: selection, inherited: inherited, names: names, status: status)
        } label: {
            LabeledContent(label) {
                Text(selection.wrappedValue.isEmpty ? (inherited ?? "未设置") : selection.wrappedValue)
                    .lineLimit(2).multilineTextAlignment(.trailing)
            }
        }
    }

    private func assignment(_ work: AIWork) -> Binding<String> {
        Binding(get: { profile.assignments?[work.rawValue] ?? "" }, set: { id in
            var values = profile.assignments ?? [:]
            values[work.rawValue] = id.isEmpty ? nil : id
            profile.assignments = values
            if profile.selectedModel(for: .index) == nil { profile.backgroundIndex = nil }
        })
    }

    var body: some View {
        Form {
            Section {
                choice("默认模型", $profile.model)
                choice("轻量备用模型", Binding(get: { profile.lightweight ?? "" }, set: { id in
                    profile.lightweight = id.isEmpty ? nil : id
                    if profile.selectedModel(for: .index) == nil { profile.backgroundIndex = nil }
                }), inherited: "未设置")
                Button("刷新模型列表", systemImage: "arrow.clockwise") { refresh += 1 }
            } footer: { Text(status) }

            if profile.destination?.host?.lowercased() == "api.openai.com" {
                Section {
                    Button("使用 GPT-6 推荐分配") { choosingPreset = true }
                        .confirmationDialog("替换当前的模型分配？", isPresented: $choosingPreset, titleVisibility: .visible) {
                            Button("日常问答用 Terra") { profile.useOpenAITiers(research: false) }
                            Button("知识库问答用 Astra") { profile.useOpenAITiers(research: true) }
                            Button("取消", role: .cancel) {}
                        } message: {
                            Text("会重设各项模型，返回 AI 设置点保存后生效。选择 Astra 后，每次在线知识库问答都会使用它，费用较高。")
                        }
                } footer: {
                    Text("GPT-6 Luna 负责轻量备用，GPT-6.1 Terra 负责翻译、看图和补查。知识库问答可选 Terra 或 GPT-6.3 Astra，深度研究用 Astra。")
                }
            }

            Section {
                ForEach(AIWork.allCases.filter(\.simple), id: \.self) { work in
                    choice(work.label, assignment(work), inherited: "自动")
                }
            } header: { Text("日常整理") } footer: {
                Text("自动时先用设备端 AI，不可用时改用轻量模型。未选轻量模型时，标题和标签从原文提取，其余使用默认模型。单独指定的在线模型优先。")
            }
            Section {
                ForEach(AIWork.allCases.filter { !$0.simple }, id: \.self) { work in
                    choice(work.label, assignment(work), inherited: "跟随默认")
                }
            } header: { Text("看图与问答") } footer: {
                Text("看图需选择支持图片的模型。所有选择共用此服务和密钥。")
            }
            Section {
                Toggle("保存时允许在线补全", isOn: Binding(
                    get: { profile.backgroundIndex == true }, set: { profile.backgroundIndex = $0 }))
                    .disabled(profile.selectedModel(for: .index) == nil)
            } footer: {
                Text("需先选轻量模型或为标题和标签指定模型。开启自动生成和在线 AI 后，保存或分享导入时可能发送正文前 4500 字，补全空白标题和标签。关闭后保存只在本机处理。")
            }
        }
        .navigationTitle("按功能选择模型")
        .task(id: refresh) {
            guard refresh > 0 || names.isEmpty else { return }
            guard let url = profile.catalogURL else {
                status = "当前服务无法自动获取列表。点选功能可手动填写模型名称。"
                return
            }
            status = "正在获取模型列表…"
            do {
                var request = URLRequest(url: url, timeoutInterval: 15)
                request.setValue("Bearer " + profile.key, forHTTPHeaderField: "Authorization")
                let list = try AIProfile.modelNames(try await responseData(request, limit: 4 * 1024 * 1024))
                guard !Task.isCancelled, !list.isEmpty else { throw URLError(.cannotParseResponse) }
                names = list
                status = "已获取 \(list.count) 个模型。可搜索或手动输入，返回 AI 设置后点保存。"
            } catch {
                if !Task.isCancelled { status = "无法更新列表。可手动输入，已有选择会保留。" }
            }
        }
    }
}

private struct ModelPicker: View {
    let label: String
    @Binding var selection: String
    let inherited: String?
    let names: [String]
    let status: String
    @State private var search = ""
    @Environment(\.dismiss) private var dismiss
    private var typed: String { search.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func row(_ title: String, _ value: String) -> some View {
        Button {
            selection = value
            dismiss()
        } label: {
            HStack {
                Text(title).foregroundStyle(.primary)
                Spacer()
                if selection == value { Image(systemName: "checkmark") }
            }
        }
    }

    var body: some View {
        List {
            Section {
                if let inherited { row(inherited, "") }
                if !selection.isEmpty && !names.contains(selection) { row(selection, selection) }
                if !typed.isEmpty && !names.contains(typed) && typed.utf8.count <= 256 {
                    row("使用「" + typed + "」", typed)
                        .accessibilityIdentifier("useManualModel")
                }
            } footer: { if names.isEmpty { Text(status) } }
            if !names.isEmpty {
                Section("服务提供的模型") {
                    ForEach(names.filter { typed.isEmpty || $0.localizedCaseInsensitiveContains(typed) }, id: \.self) {
                        row($0, $0)
                    }
                }
            }
        }
        .navigationTitle(label)
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "搜索或输入模型名称")
        .textInputAutocapitalization(.never).autocorrectionDisabled()
    }
}
