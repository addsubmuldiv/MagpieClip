import PhotosUI
import UniformTypeIdentifiers
import ImageIO

// 相册只授予用户实际选择的图片。临时 URL 仅在 provider 回调中有效，按选择顺序逐张复制。
private func copyImage(_ url: URL, to dest: URL) throws -> String {
    let info = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
    guard info.isRegularFile == true, let size = info.fileSize, (1 ... 40 * 1024 * 1024).contains(size),
          let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let type = CGImageSourceGetType(source), let mime = UTType(type as String)?.preferredMIMEType,
          mime.hasPrefix("image/") else { throw CocoaError(.fileReadCorruptFile) }
    try FileManager.default.copyItem(at: url, to: dest)
    return mime
}

@MainActor private final class ImagePicker: NSObject, PHPickerViewControllerDelegate, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
    static var active: ImagePicker?
    let folder: URL
    let limit: Int
    let finish: (String?) -> Void
    init(folder: URL, limit: Int, finish: @escaping (String?) -> Void) {
        self.folder = folder
        self.limit = limit
        self.finish = finish
    }

    func present(from root: UIViewController, files: Bool) {
        let sheet: UIViewController
        if files {
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.image], asCopy: true)
            picker.allowsMultipleSelection = limit > 1
            picker.delegate = self
            sheet = picker
        } else {
            var config = PHPickerConfiguration()
            config.filter = .images
            config.selectionLimit = limit
            config.selection = .ordered
            config.preferredAssetRepresentationMode = .current
            let picker = PHPickerViewController(configuration: config)
            picker.delegate = self
            sheet = picker
        }
        sheet.presentationController?.delegate = self
        root.present(sheet, animated: true)
    }

    func complete(_ types: [String]?) {
        guard Self.active === self else { return }
        Self.active = nil
        finish(types.flatMap { try? JSONEncoder().encode($0) }.map { String(decoding: $0, as: UTF8.self) })
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { complete([]) }
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { complete([]) }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard urls.count <= limit else { return complete(nil) }
        let dir = folder
        Task {
            let types = await Task.detached {
                try? urls.enumerated().map { i, url in
                    try copyImage(url, to: dir.appendingPathComponent(String(i)))
                }
            }.value
            complete(types)
        }
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        Task {
            var types: [String] = []
            for item in results {
                let dest = folder.appendingPathComponent(String(types.count))
                let type: String? = await withCheckedContinuation { continuation in
                    item.itemProvider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { url, _ in
                        continuation.resume(returning: url.flatMap { try? copyImage($0, to: dest) })
                    }
                }
                guard let type else { return complete(nil) }
                types.append(type)
            }
            complete(types)
        }
    }
}

@_cdecl("magpie_pick_images")
func pickImages(_ files: Bool, _ limit: UInt8, _ directory: UnsafePointer<CChar>, _ ticket: UInt,
                _ callback: @escaping @convention(c) (UInt, UnsafePointer<CChar>?) -> Void) {
    let folder = URL(fileURLWithPath: String(cString: directory), isDirectory: true)
    Task { @MainActor in
        guard let root = presentationRoot(), root.presentedViewController == nil, ImagePicker.active == nil
        else { callback(ticket, nil); return }
        let picker = ImagePicker(folder: folder, limit: Int(limit)) { reply in
            guard let reply else { callback(ticket, nil); return }
            reply.withCString { callback(ticket, $0) }
        }
        ImagePicker.active = picker
        picker.present(from: root, files: files)
    }
}
