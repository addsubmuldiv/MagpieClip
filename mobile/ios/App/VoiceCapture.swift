import AVFoundation
import Speech
import SwiftUI
import Vision

// 麦克风和识别器共享同一批采样。识别器提前结束、不可用或未授权时，录音仍然独立完成。
// 停止时等待最后一次写入，释放编码器后才允许读 M4A 文件。
final class RecordingSink: @unchecked Sendable {
    private let lock = NSLock()
    private var file: AVAudioFile?
    private var failed = false
    private var frames: Int64 = 0
    private var peak: Float = 0
    private var hasSignal = false
    private var hasSamples = false
    private let sampleRate: Double
    private var speechInput: SFSpeechAudioBufferRecognitionRequest?
    init(url: URL, format: AVAudioFormat, speechInput: SFSpeechAudioBufferRecognitionRequest? = nil) throws {
        self.speechInput = speechInput
        sampleRate = format.sampleRate
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: format.sampleRate,
            AVNumberOfChannelsKey: format.channelCount, AVEncoderBitRateKey: 64000
        ]
        file = try AVAudioFile(forWriting: url, settings: settings,
                               commonFormat: format.commonFormat, interleaved: format.isInterleaved)
    }

    func append(_ buffer: AVAudioPCMBuffer) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard let file, !failed else { return true }
        do {
            try file.write(from: buffer)
            frames += Int64(buffer.frameLength)
            // 镜像时系统可能给出正常的时间戳、帧数和权限，但每个样本都是零。
            // 只有全零才拒收，轻声和远处的录音仍可保留。
            if let channels = buffer.floatChannelData {
                let count = Int(buffer.format.channelCount)
                for c in 0..<(buffer.format.isInterleaved ? 1 : count) {
                    let samples = channels[c]
                    for i in 0..<(Int(buffer.frameLength) * buffer.stride) {
                        peak = max(peak, abs(samples[i]))
                    }
                }
                if peak > 0 { hasSamples = true }
            } else if buffer.frameLength > 0 {
                hasSamples = true
            }
            if peak > 0.001 { hasSignal = true }
            speechInput?.append(buffer)
            return true
        } catch {
            failed = true
            return false
        }
    }

    // 界面只读时长和最近一个时间窗的音量，不排队持有麦克风缓冲区。
    func meter() -> (seconds: Int, level: Float, silent: Bool) {
        lock.lock()
        defer { peak = 0; lock.unlock() }
        return (Int(Double(frames) / sampleRate), min(1, sqrt(peak)), !hasSamples)
    }

    // 实时识别可能比录音更早结束。及时断开，避免继续向已结束的请求积压采样。
    func stopRecognition() {
        lock.lock()
        let input = speechInput
        speechInput = nil
        lock.unlock()
        input?.endAudio()
    }

    var tooQuiet: Bool {
        lock.lock()
        defer { lock.unlock() }
        return !hasSignal
    }

    func close() -> Bool {
        stopRecognition()
        lock.lock()
        defer { lock.unlock() }
        file = nil
        return frames > 0 && hasSamples
    }
}

@MainActor
private final class Dictation: ObservableObject {
    @Published var text = ""
    @Published var status = "准备录音…"
    @Published var listening = false
    @Published var running = false
    @Published var ready = false
    @Published var quiet = false
    @Published var seconds = 0
    @Published var levels = Array(repeating: Float.zero, count: 44)
    private var generation = UUID()
    private var engine: AVAudioEngine?
    private var sink: RecordingSink?
    private var restoreSession: (() -> Void)?
    private var recognizer: SFSpeechRecognizer?
    private var task: SFSpeechRecognitionTask?
    private var timer: Task<Void, Never>?
    private var silentInput = false
    private var ext = "m4a"
    private let maxBytes = 32 * 1024 * 1024

    var payload: String {
        guard ready, let data = try? JSONEncoder().encode(["text": text, "ext": ext]) else { return "" }
        return String(decoding: data, as: UTF8.self)
    }

    func start(_ file: URL?, in folder: URL) async {
        guard !running, !ready else { return }
        running = true
        silentInput = false
        quiet = false
        text = ""
        levels = Array(repeating: 0, count: levels.count)
        seconds = 0
        status = "正在准备…"
        let current = generation
        ext = file?.pathExtension.lowercased() ?? "m4a"
        guard ["m4a","mp3","wav","aac","flac","caf","aif","aiff"].contains(ext) else {
            return end("请选择 M4A、MP3、WAV、AAC、FLAC、CAF 或 AIFF 录音。")
        }
        let url = folder.appendingPathComponent("voice." + ext)
        if let original = file {
            let access = original.startAccessingSecurityScopedResource()
            defer { if access { original.stopAccessingSecurityScopedResource() } }
            do {
                let info = try original.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
                guard info.isRegularFile == true, let size = info.fileSize, size > 0, size <= maxBytes
                else { return end("请选择不超过 32 MB 的录音。") }
                try? FileManager.default.removeItem(at: url)
                try FileManager.default.copyItem(at: original, to: url)
                let audio = try AVAudioFile(forReading: url)
                guard audio.length > 0 else { return end("文件中没有可播放的录音。") }
                seconds = Int((Double(audio.length) / audio.processingFormat.sampleRate).rounded(.up))
                ready = true
            } catch { return end("未能读取录音，请重新选择。") }
        } else {
            let allowed = await AVAudioApplication.requestRecordPermission()
            guard current == generation else { return }
            guard allowed else { return end("请在系统设置中允许使用麦克风。") }
        }

        var speech = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN"))
        if speech?.supportsOnDeviceRecognition == true && speech?.isAvailable == true {
            let permission = await withCheckedContinuation { c in
                SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0) }
            }
            guard current == generation else { return }
            if permission != .authorized { speech = nil }
        } else { speech = nil }
        recognizer = speech
        let request: SFSpeechRecognitionRequest?
        if file != nil {
            guard speech != nil else { return end("本机暂时无法转写，可直接加入原录音。") }
            request = SFSpeechURLRecognitionRequest(url: url)
            status = "正在转写录音…"
        } else {
            let input = speech == nil ? nil : SFSpeechAudioBufferRecognitionRequest()
            request = input
            let session = AVAudioSession.sharedInstance()
            let category = session.category, mode = session.mode, options = session.categoryOptions
            // 停用录音会话不会自动重置只录不放的类别，必须恢复才能在草稿中立即回听。
            restoreSession = {
                try? session.setActive(false, options: .notifyOthersOnDeactivation)
                try? session.setCategory(category, mode: mode, options: options)
            }
            do {
                try session.setCategory(.record, mode: .default)
                try session.setActive(true)
                let mic = AVAudioEngine()
                let node = mic.inputNode
                let format = node.outputFormat(forBus: 0)
                guard format.channelCount > 0, format.sampleRate > 0 else {
                    return end("没有可用的麦克风。")
                }
                try? FileManager.default.removeItem(at: url)
                let writer = try RecordingSink(url: url, format: format, speechInput: input)
                node.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buffer, _ in
                    if !writer.append(buffer) {
                        Task { @MainActor in
                            if self?.generation == current { self?.end("录音写入中断，请检查可用空间和已录部分。") }
                        }
                    }
                }
                engine = mic
                sink = writer
                try mic.start()
                listening = true
                status = speech == nil ? "正在录音，本机暂时无法转写" : "正在录音并转写普通话"
                timer = Task { [weak self] in
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .milliseconds(120))
                        guard !Task.isCancelled, let self, self.generation == current else { return }
                        let reading = writer.meter()
                        self.levels = Array(self.levels.dropFirst()) + [reading.level]
                        guard self.seconds != reading.seconds else { continue }
                        self.seconds = reading.seconds
                        if reading.seconds >= 2 && reading.silent {
                            self.end("没有收到麦克风声音，请检查麦克风后重试。")
                            return
                        }
                        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                        if size >= self.maxBytes - 512 * 1024 || self.seconds >= 3600 {
                            self.end("本段已达上限，加入草稿后可继续录下一段。")
                            return
                        }
                    }
                }
            } catch {
                return end("未能开始录音，请检查麦克风和可用空间。")
            }
        }
        guard let speech, let request else { return }
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        task = speech.recognitionTask(with: request) { [weak self] result, error in
            Task { @MainActor in
                guard let self, self.generation == current else { return }
                if let result { self.text = result.bestTranscription.formattedString }
                if result?.isFinal == true || error != nil {
                    if self.listening {
                        self.sink?.stopRecognition()
                        self.status = "仍在录音，实时转写已停止"
                        self.task = nil
                    } else {
                        self.end(error == nil ? "转写完成，请核对文字。" : "转写中断，可加入原录音和已有文字。")
                    }
                }
            }
        }
    }

    private func closeMic() {
        defer {
            restoreSession?()
            restoreSession = nil
        }
        guard let mic = engine else { return }
        timer?.cancel()
        timer = nil
        mic.stop()
        mic.inputNode.removeTap(onBus: 0)
        engine = nil
        if let sink {
            let reading = sink.meter()
            seconds = max(1, reading.seconds)
            silentInput = reading.silent
        }
        ready = sink?.close() ?? false
        quiet = ready && sink?.tooQuiet == true
        sink = nil
        listening = false
    }

    func stop() {
        closeMic()
        if silentInput { return end("") }
        guard task != nil else { return end(ready ? "录音已停止" : "没有录到声音，请重试。") }
        status = "正在补全最后一句…"
        let current = generation
        Task {
            try? await Task.sleep(for: .seconds(3))
            if generation == current { end("录音已保留，请核对文字。") }
        }
    }

    func end(_ message: String) {
        generation = UUID()
        closeMic()
        task?.cancel()
        task = nil
        recognizer = nil
        if silentInput {
            if AVAudioApplication.shared.isInputMuted {
                status = "麦克风已静音，请解除静音后重新录音。"
            } else if presentationRoot()?.traitCollection.sceneCaptureState == .active {
                status = "没有收到声音。请退出镜像或录屏，直接在 iPhone 上重新录音。"
            } else {
                status = "没有收到声音。请检查麦克风后重新录音。"
            }
        } else {
            status = message
        }
        running = false
    }
}

private struct VoiceSheet: View {
    @StateObject private var model = Dictation()
    @State private var choosing = false
    @State private var discard = false
    let folder: URL
    let file: Bool
    let finish: (String) -> Void
    var body: some View {
        NavigationStack {
            VStack(spacing: 18) {
                ScrollView {
                    VStack(spacing: 16) {
                        if model.listening || model.ready {
                            Text(String(format: "%02d:%02d", model.seconds / 60, model.seconds % 60))
                                .font(.system(size: 48, weight: .medium, design: .rounded).monospacedDigit())
                                .foregroundStyle(model.listening ? Color.red : Color.primary)
                                .padding(.top, 22)
                            if !file {
                                HStack(spacing: 3) {
                                    ForEach(model.levels.indices, id: \.self) { index in
                                        Capsule().frame(height: 4 + 66 * CGFloat(model.levels[index]))
                                    }
                                }
                                .frame(height: 72)
                                .foregroundStyle(model.listening ? Color.red : Color.accentColor)
                                .accessibilityHidden(true)
                            }
                        } else if model.running {
                            ProgressView()
                        }
                        Label(model.status, systemImage: model.listening ? "mic.fill" : model.ready ? "waveform" : "info.circle")
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                        if model.quiet {
                            Label("录到的声音很轻，请检查麦克风，加入草稿后可回听。", systemImage: "exclamationmark.triangle")
                                .foregroundStyle(.orange).font(.callout)
                        }
                        if !model.text.isEmpty || model.ready {
                            VStack(alignment: .leading, spacing: 10) {
                                Text(model.text.isEmpty ? "暂无转写" : "转写内容")
                                    .font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
                                Text(model.text.isEmpty ? "可以先保存原录音，稍后回听并补写文字。" : model.text)
                                    .lineSpacing(5)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding()
                            .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16))
                        }
                    }.padding(.horizontal, 2)
                }
                Text("仅在本机转写。加入草稿后可回听和校对。已连接个人库时，保存后会同步原录音。")
                    .font(.footnote).foregroundStyle(.secondary)
                if model.ready && !model.running {
                    Button {
                        model.end("")
                        Haptic.tap.play()
                        finish(model.payload)
                    } label: {
                        Label("加入草稿", systemImage: "checkmark").frame(maxWidth: .infinity)
                    }.buttonStyle(.borderedProminent).controlSize(.large)
                } else {
                    Button {
                        if model.listening { model.stop(); Haptic.tap.play() }
                        else if model.running { model.end("已停止，请核对文字。") }
                        else if file { choosing = true }
                        else { Task { await model.start(nil, in: folder) } }
                    } label: {
                        Label(model.running ? (model.listening ? "停止录音" : "停止转写") : file ? "选择录音文件" : "重新录音",
                              systemImage: model.running ? "stop.fill" : file ? "folder" : "mic.fill")
                            .frame(maxWidth: .infinity)
                    }.buttonStyle(.borderedProminent).controlSize(.large)
                        .tint(model.listening ? .red : .accentColor)
                }
            }
            .padding().navigationTitle(file ? "录音转文字" : "语音记录").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") {
                        if !file && (model.listening || model.ready) {
                            if model.listening { model.stop() }
                            discard = true
                        } else { model.end(""); finish("") }
                    }
                    .confirmationDialog("放弃这段录音？", isPresented: $discard, titleVisibility: .visible) {
                        Button("放弃录音", role: .destructive) { model.end(""); finish("") }
                        Button("保留录音", role: .cancel) {}
                    }
                }
            }
        }
        .task { if file { choosing = true } else { await model.start(nil, in: folder) } }
        .fileImporter(isPresented: $choosing, allowedContentTypes: [.audio], allowsMultipleSelection: false) { result in
            if case .success(let urls) = result, let url = urls.first { Task { await model.start(url, in: folder) } }
            else { model.end("无法打开录音，请重新选择。") }
        } onCancellation: { model.end("请选择录音文件。") }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
            model.end("已停止，请核对录音。")
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { _ in
            if model.listening { model.end("录音中断，请核对文字。") }
        }
        .onDisappear { model.end("") }
    }
}

@MainActor func activeWindow() -> UIWindow? {
    UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        .first { $0.activationState == .foregroundActive }?.keyWindow
}

@MainActor func presentationRoot() -> UIViewController? {
    activeWindow()?.rootViewController
}

@_cdecl("magpie_voice")
func voiceCapture(_ file: Bool, _ directory: UnsafePointer<CChar>, _ ticket: UInt, _ callback: @escaping @convention(c) (UInt, UnsafePointer<CChar>?) -> Void) {
    let folder = URL(fileURLWithPath: String(cString: directory), isDirectory: true)
    Task { @MainActor in
        guard let root = presentationRoot(), root.presentedViewController == nil else { callback(ticket, nil); return }
        var finished = false
        let view = VoiceSheet(folder: folder, file: file) { [weak root] value in
            guard !finished else { return }
            finished = true
            root?.dismiss(animated: true)
            value.withCString { callback(ticket, $0) }
        }
        let sheet = UIHostingController(rootView: view)
        sheet.isModalInPresentation = true
        root.present(sheet, animated: true)
    }
}

@_cdecl("magpie_ocr")
func recognizeImage(_ data: UnsafePointer<UInt8>, _ size: Int) -> UnsafeMutablePointer<CChar>? {
    autoreleasepool {
        guard let source = CGImageSourceCreateWithData(Data(bytes: data, count: size) as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 3200] as CFDictionary) else { return nil }
        let request = VNRecognizeTextRequest()
        request.recognitionLanguages = ["zh-Hans", "en-US"]
        request.recognitionLevel = .accurate
        do {
            try VNImageRequestHandler(cgImage: image).perform([request])
            return strdup((request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n"))
        } catch { return nil }
    }
}
