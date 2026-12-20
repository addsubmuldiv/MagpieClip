import CryptoKit
import Foundation
import Security

// 配置和密钥一起保存，避免服务切换后旧凭据留在新地址。仅主应用能访问。
struct AIProfile: Codable, Equatable {
    var address = "https://api.openai.com/v1/responses"
    var model = "gpt-5.4-mini"
    var key = ""
    var form = "responses"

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

    func request(prompt: String, instructions: String) throws -> URLRequest {
        guard let url = destination else { throw URLError(.badURL) }
        var request = URLRequest(url: url, timeoutInterval: 90)
        request.httpMethod = "POST"
        request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body: [String: Any] = ["model": model, "stream": false]
        if form == "responses" {
            body["instructions"] = instructions
            body["input"] = prompt
        } else {
            body["messages"] = [
                ["role": "system", "content": instructions], ["role": "user", "content": prompt],
            ]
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
        let profile = try JSONDecoder().decode(AIProfile.self, from: plain)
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
