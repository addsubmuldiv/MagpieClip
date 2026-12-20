import AVFoundation
import SwiftUI
import VisionKit

// 扫描结果只在当前原生页面内拼合。扫到网址或其他二维码不会触发跳转。
private struct CodesCamera: UIViewControllerRepresentable {
    let found: (String) -> Void
    let fail: () -> Void
    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let owner: CodesCamera
        init(_ owner: CodesCamera) { self.owner = owner }
        func dataScanner(
            _ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem],
            allItems: [RecognizedItem]
        ) {
            for case .barcode(let code) in addedItems {
                if let text = code.payloadStringValue { owner.found(text) }
            }
        }
        // 电脑在同一位置换码时，系统可能更新已有条目，而非新增一条。
        func dataScanner(
            _ dataScanner: DataScannerViewController, didUpdate updatedItems: [RecognizedItem],
            allItems: [RecognizedItem]
        ) {
            for case .barcode(let code) in updatedItems {
                if let text = code.payloadStringValue { owner.found(text) }
            }
        }
        func dataScanner(
            _ dataScanner: DataScannerViewController,
            becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable
        ) {
            owner.fail()
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let camera = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .accurate, recognizesMultipleItems: false, isGuidanceEnabled: false,
            isHighlightingEnabled: true)
        camera.delegate = context.coordinator
        DispatchQueue.main.async {
            do { try camera.startScanning() } catch { fail() }
        }
        return camera
    }
    func updateUIViewController(_ uiViewController: DataScannerViewController, context: Context) {}
    static func dismantleUIViewController(_ uiViewController: DataScannerViewController, coordinator: Coordinator)
    {
        uiViewController.stopScanning()
    }
}

struct AIImport: View {
    let receive: (AIProfile) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var first = ""
    @State private var allowed = false
    @State private var error = ""
    @State private var done = false

    var body: some View {
        NavigationStack {
            VStack(spacing: 22) {
                Text(first.isEmpty ? "请扫描电脑上的传输码" : "在电脑上点「已扫描，显示解锁码」，再扫描第二张码")
                    .font(.headline).multilineTextAlignment(.center)
                if allowed {
                    CodesCamera(found: scan, fail: unavailable).clipShape(RoundedRectangle(cornerRadius: 20))
                }
                if !error.isEmpty { Text(error).foregroundStyle(.red) }
                Spacer()
            }.padding()
                .navigationTitle("从电脑导入").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } } }
                .task {
                    if DataScannerViewController.isSupported,
                        await AVCaptureDevice.requestAccess(for: .video), DataScannerViewController.isAvailable
                    {
                        allowed = true
                    } else {
                        unavailable()
                    }
                }
        }
    }

    private func unavailable() {
        allowed = false
        error = "无法扫码，请检查相机权限，或返回手动填写。"
    }

    private func scan(_ value: String) {
        guard !done else { return }
        if value.hasPrefix("magpie-ai:1:") {
            first = value
            error = ""
        } else if !first.isEmpty && value.hasPrefix("magpie-unlock:1:") {
            do {
                let profile = try AIProfile.unpack(first, value)
                done = true
                receive(profile)
                dismiss()
            } catch {
                first = ""
                self.error = "两张码不匹配或已过期，请重新生成。"
            }
        }
    }
}
