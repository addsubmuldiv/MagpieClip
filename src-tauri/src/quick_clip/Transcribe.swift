import Foundation
import Speech

// 仅在 Rust 后台线程调用。系统授权和识别回调异步返回，超时后不再使用临时文件。
@available(macOS 10.15, *)
private final class VoiceJob {
    let done = DispatchSemaphore(value: 0)
    var task: SFSpeechRecognitionTask?
    var result: String?
    var closed = false

    func run(_ url: URL) {
        guard !closed, let engine = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")),
              engine.isAvailable, engine.supportsOnDeviceRecognition else { done.signal(); return }
        let request = SFSpeechURLRecognitionRequest(url: url)
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        if #available(macOS 13, *) { request.addsPunctuation = true }
        task = engine.recognitionTask(with: request) { [weak self] output, error in
            guard let self, output?.isFinal == true || error != nil else { return }
            DispatchQueue.main.async {
                guard !self.closed else { return }
                self.closed = true
                self.result = output?.bestTranscription.formattedString
                self.task = nil
                self.done.signal()
            }
        }
    }
}

@_cdecl("magpie_transcribe")
public func transcribe(_ path: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
    guard #available(macOS 10.15, *), !Thread.isMainThread,
          Bundle.main.object(forInfoDictionaryKey:"NSSpeechRecognitionUsageDescription") != nil else { return nil }
    let file = URL(fileURLWithPath: String(cString: path))
    let job = VoiceJob()
    DispatchQueue.main.async {
        SFSpeechRecognizer.requestAuthorization { status in
            guard status == .authorized else { job.done.signal(); return }
            DispatchQueue.main.async { job.run(file) }
        }
    }
    guard job.done.wait(timeout: .now() + 90) == .success else {
        DispatchQueue.main.async { job.closed = true; job.task?.cancel() }
        return nil
    }
    guard let result = job.result else { return nil }
    return strdup(result)
}
