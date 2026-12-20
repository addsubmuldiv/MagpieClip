import AVFoundation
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

@MainActor private final class ImagePicker: NSObject, PHPickerViewControllerDelegate, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    static var active: ImagePicker?
    let folder: URL
    let limit: Int
    let finish: (String?) -> Void
    init(folder: URL, limit: Int, finish: @escaping (String?) -> Void) {
        self.folder = folder
        self.limit = limit
        self.finish = finish
    }

    // 滑选松手时 WebView 不一定允许触发文件输入框。两处拍照都从这里打开系统相机。
    func present(from root: UIViewController, source: UInt8) async {
        let sheet: UIViewController
        if source == 2 {
            guard UIImagePickerController.isSourceTypeAvailable(.camera) else { return fail("unavailable") }
            let allowed = await AVCaptureDevice.requestAccess(for: .video)
            guard allowed else { return fail("denied") }
            guard root.viewIfLoaded?.window != nil, root.presentedViewController == nil else { return complete(nil) }
            let camera = UIImagePickerController()
            camera.sourceType = .camera
            camera.cameraCaptureMode = .photo
            camera.modalPresentationStyle = .fullScreen
            camera.delegate = self
            sheet = camera
        } else if source == 1 {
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

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        picker.dismiss(animated: true) { self.complete([]) }
    }

    func imagePickerController(_ picker: UIImagePickerController,
                               didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        let dest = folder.appendingPathComponent("0")
        // 相机通常只返回 UIImage。优先保留原文件，没有文件时异步编码，避免阻塞关闭动画。
        let file = info[.imageURL] as? URL
        let image = info[.originalImage] as? UIImage
        picker.dismiss(animated: true) {
            Task {
                let mime = await Task.detached { () -> String? in
                    if let file, let type = try? copyImage(file, to: dest) { return type }
                    guard let data = image?.jpegData(compressionQuality: 0.95),
                          (1 ... 40 * 1024 * 1024).contains(data.count) else { return nil }
                    do { try data.write(to: dest, options: .atomic); return "image/jpeg" }
                    catch { return nil }
                }.value
                self.complete(mime.map { [$0] })
            }
        }
    }

    func fail(_ reason: String) {
        guard Self.active === self else { return }
        Self.active = nil
        finish(reason)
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
func pickImages(_ source: UInt8, _ limit: UInt8, _ directory: UnsafePointer<CChar>, _ ticket: UInt,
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
        await picker.present(from: root, source: source)
    }
}
