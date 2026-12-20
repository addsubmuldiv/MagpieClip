import CryptoKit
import Foundation
import Security

// 以稳定的任务名保存分配。原生端按收到的材料识别任务，网页不能指定外发地址或任意模型。
enum AIWork: String, CaseIterable {
    case index, voice, brief, tasks, translate, image, answer, plan, research
    static let backgroundTitle = "自动生成标题和标签"

    var label: String {
        switch self {
        case .index: return "标题和标签"
        case .voice: return "整理转写"
        case .brief: return "提炼摘要"
        case .tasks: return "提取待办"
        case .translate: return "中英互译"
        case .image: return "理解图片"
        case .answer: return "知识库问答"
        case .plan: return "补充查找"
        case .research: return "深度研究"
        }
    }
    var simple: Bool { self != .image && self != .answer && self != .plan && self != .research }

    static func detect(_ rows: [Excerpt]) -> AIWork? {
        if captureTask(rows) {
            if rows[1].title == backgroundTitle { return .index }
            return allCases.first { ($0.simple || $0 == .image) && $0.label == rows[1].title }
        }
        switch rows.first?.title {
        case "本地检索工具说明": return .plan
        case "用户问题": return .answer
        case "深度研究要求": return .research
        default: return nil
        }
    }
}

// 配置和密钥一起保存，避免服务切换后旧凭据留在新地址。仅主应用能访问。
struct AIProfile: Codable, Equatable {
    var address = "https://api.openai.com/v1/responses"
    var model = "gpt-6.1-terra"
    var key = ""
    var form = "responses"
    // 可选字段兼容原先的单模型钥匙串记录和电脑传输码。
    var lightweight: String? = "gpt-6-luna"
    var assignments: [String: String]?
    var backgroundIndex: Bool?

    // 仅由用户在 OpenAI 设置中主动套用。保留已有服务、密钥和保存时的授权。
    mutating func useOpenAITiers(research: Bool) {
        guard destination?.host?.lowercased() == "api.openai.com" else { return }
        model = "gpt-6.1-terra"
        lightweight = "gpt-6-luna"
        assignments = [AIWork.translate.rawValue: model, AIWork.research.rawValue: "gpt-6.3-astra"]
        if research { assignments?[AIWork.answer.rawValue] = "gpt-6.3-astra" }
    }

    func selectedModel(for task: AIWork) -> String? {
        if let id = assignments?[task.rawValue], !id.isEmpty { return id }
        if task.simple, let lightweight, !lightweight.isEmpty { return lightweight }
        // 旧配置未授权标题和标签使用在线服务，不能自动继承通用模型。
        return task == .index ? nil : model
    }

    func selecting(_ task: AIWork?) -> AIProfile {
        var copy = self
        if let task, let chosen = selectedModel(for: task) { copy.model = chosen }
        return copy
    }

    // 任务只保留目的地指纹。排队期间换了服务或模型时需要重新确认。
    var researchRecipient: String {
        let value = [address, form, selectedModel(for: .research) ?? ""].joined(separator: "\n")
        return SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    var catalogURL: URL? {
        guard var url = destination else { return nil }
        if url.path.hasSuffix("/chat/completions") { url.deleteLastPathComponent() }
        else if !url.path.hasSuffix("/responses") { return nil }
        return url.deletingLastPathComponent().appendingPathComponent("models")
    }

    static func modelNames(_ data: Data) throws -> [String] {
        struct Catalog: Decodable {
            struct Entry: Decodable { let id: String }
            let data: [Entry]
        }
        let names = try JSONDecoder().decode(Catalog.self, from: data).data.map(\.id)
        return Set(names.filter { !$0.isEmpty && $0.utf8.count <= 256 && !$0.contains(where: \.isNewline) }).sorted()
    }

    var destination: URL? {
        guard let url = URL(string: address), url.scheme?.lowercased() == "https",
            let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
            url.query == nil, url.fragment == nil, ["chat", "responses"].contains(form),
            !model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            !key.contains(where: { $0.isWhitespace })
        else { return nil }
        return url
    }

    func request(prompt: String, instructions: String, image: String? = nil, outputLimit: Int? = nil) throws -> URLRequest {
        guard let url = destination else { throw URLError(.badURL) }
        // 研究问答可能在首个响应前推理较久，仍允许用户在预览中取消。
        let research = url.host?.lowercased() == "api.openai.com" && model == "gpt-6.3-astra"
        var request = URLRequest(url: url, timeoutInterval: research ? 180 : 90)
        request.httpMethod = "POST"
        request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body: [String: Any] = ["model": model, "stream": false]
        if form == "responses" {
            body["instructions"] = instructions
            if let image {
                body["input"] = [["role": "user", "content": [
                    ["type": "input_text", "text": prompt],
                    ["type": "input_image", "image_url": image]
                ]]] as [[String: Any]]
            } else {
                body["input"] = prompt
            }
        } else {
            var content: Any = prompt
            if let image {
                content = [
                    ["type": "text", "text": prompt],
                    ["type": "image_url", "image_url": ["url": image]]
                ] as [[String: Any]]
            }
            body["messages"] = [
                ["role": "system", "content": instructions], ["role": "user", "content": content],
            ] as [[String: Any]]
        }
        if let outputLimit {
            let field = form == "responses" ? "max_output_tokens" :
                (url.host?.lowercased() == "api.openai.com" ? "max_completion_tokens" : "max_tokens")
            body[field] = outputLimit
        }
        if url.host?.lowercased() == "api.openai.com" { body["store"] = false }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return request
    }

    func answer(_ bytes: Data) throws -> String {
        guard let value = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] else {
            throw URLError(.cannotParseResponse)
        }
        let answer: String
        if form == "responses" {
            if let status = value["status"] as? String, status != "completed" {
                throw URLError(.cannotParseResponse)
            }
            let items = value["output"] as? [[String: Any]] ?? []
            answer = items.filter { $0["type"] as? String == "message" }
                .flatMap { $0["content"] as? [[String: Any]] ?? [] }
                .compactMap { $0["type"] as? String == "output_text" ? $0["text"] as? String : nil }
                .joined(separator: "\n")
        } else {
            let choice = (value["choices"] as? [[String: Any]])?.first
            answer = (choice?["message"] as? [String: Any])?["content"] as? String ?? ""
        }
        guard !answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw URLError(.cannotDecodeContentData)
        }
        return answer
    }

    static func unpack(_ first: String, _ second: String, now: Date = Date()) throws -> AIProfile {
        struct Envelope: Decodable { let expires: Int64 }
        let prefix = "magpie-ai:1:"
        let unlock = "magpie-unlock:1:"
        guard first.hasPrefix(prefix), second.hasPrefix(unlock), first.utf8.count < 4096,
            let bytes = Data(base64Encoded: String(first.dropFirst(prefix.count))),
            let secret = Data(base64Encoded: String(second.dropFirst(unlock.count))), secret.count == 32
        else { throw URLError(.cannotDecodeContentData) }
        let plain = try AES.GCM.open(
            AES.GCM.SealedBox(combined: bytes), using: SymmetricKey(data: secret),
            authenticating: Data("magpieclip-ai-v1".utf8))
        let expires = try JSONDecoder().decode(Envelope.self, from: plain).expires
        let remaining = TimeInterval(expires) - now.timeIntervalSince1970
        guard remaining > 0, remaining <= 330 else { throw URLError(.timedOut) }
        var profile = try JSONDecoder().decode(AIProfile.self, from: plain)
        // 导入服务不能代替手机用户开启后台发送。
        profile.backgroundIndex = nil
        profile.assignments = nil
        profile.lightweight = nil
        guard profile.destination != nil else { throw URLError(.badURL) }
        return profile
    }

    private static var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "app.magpieclip.mobile.ai.v1",
            kSecAttrAccount as String: "research",
        ]
    }
    static func load() -> AIProfile? {
        var match = query
        match[kSecReturnData as String] = true
        match[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(match as CFDictionary, &result) == errSecSuccess,
            let data = result as? Data
        else { return nil }
        return try? JSONDecoder().decode(AIProfile.self, from: data)
    }
    func save() -> Bool {
        guard destination != nil, let data = try? JSONEncoder().encode(self) else { return false }
        let fields: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        let status = SecItemUpdate(Self.query as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound {
            return SecItemAdd(Self.query.merging(fields) { _, new in new } as CFDictionary, nil) == errSecSuccess
        }
        return status == errSecSuccess
    }
    static func remove() -> Bool {
        let status = SecItemDelete(query as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}
