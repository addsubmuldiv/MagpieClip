import Security
import UIKit

// 不存账号密码。手机设备凭据不通过网页、共享容器或 iCloud 钥匙串传输。
private let nasItem: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "app.magpieclip.mobile.nas",
    kSecAttrAccount as String: "personal"
]

@_cdecl("magpie_nas_load")
func loadNas() -> UnsafeMutablePointer<CChar>? {
    var query = nasItem
    query[kSecReturnData as String] = true
    var item: CFTypeRef?
    let result = SecItemCopyMatching(query as CFDictionary, &item)
    if result == errSecItemNotFound { return strdup("") }
    guard result == errSecSuccess, let data = item as? Data,
          let value = String(data: data, encoding: .utf8) else { return nil }
    return strdup(value)
}

@_cdecl("magpie_nas_save")
func saveNas(_ input: UnsafePointer<CChar>) -> Bool {
    let value = String(cString: input)
    if value.isEmpty {
        let status = SecItemDelete(nasItem as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }
    var item = nasItem
    item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    item[kSecValueData as String] = Data(value.utf8)
    return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
}

@_cdecl("magpie_nas_password")
func nasPassword(_ ticket: UInt, _ register: Bool, _ callback: @escaping @convention(c) (UInt, UnsafePointer<CChar>?) -> Void) {
    Task { @MainActor in
        guard let root = presentationRoot(), root.presentedViewController == nil else { callback(ticket, nil); return }
        let prompt = UIAlertController(title: register ? "注册个人知识库" : "登录个人知识库",
            message: register ? "请设置 10 到 128 个字符的密码。" : "请输入 MagpieClip 账号密码。", preferredStyle: .alert)
        prompt.addTextField { field in
            field.placeholder = "密码"
            field.isSecureTextEntry = true
            field.textContentType = register ? .newPassword : .password
        }
        if register {
            prompt.addTextField { field in
                field.placeholder = "确认密码"
                field.isSecureTextEntry = true
                field.textContentType = .newPassword
            }
        }
        prompt.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in callback(ticket, nil) })
        let submit = UIAlertAction(title: register ? "注册并连接" : "登录", style: .default) { [weak prompt] _ in
            let password = prompt?.textFields?.first?.text ?? ""
            password.withCString { callback(ticket, $0) }
        }
        prompt.addAction(submit)
        if register {
            submit.isEnabled = false
            let validate = UIAction { [weak prompt, weak submit] _ in
                guard let fields = prompt?.textFields else { return }
                let first = fields[0].text ?? ""
                let same = first == fields[1].text
                let valid = (10...128).contains(first.unicodeScalars.count)
                submit?.isEnabled = same && valid
                prompt?.message = valid && !same && !(fields[1].text ?? "").isEmpty
                    ? "两次输入的密码不一致。" : "请设置 10 到 128 个字符的密码。"
            }
            prompt.textFields?.forEach { $0.addAction(validate, for: .editingChanged) }
        }
        root.present(prompt, animated: true)
    }
}
