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
    @Published var waitingForInput = false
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
    private var recordingURL: URL?
    private var deadline: Task<Void, Never>?
    private var speechProblem = "本机暂时无法转写普通话"
    private var recordingStatus: String {
        task != nil ? "正在录音并转写普通话" : "正在录音，" + speechProblem
    }

    var audioURL: URL? { ready ? recordingURL : nil }
    private var inputAdvice: String {
        if AVAudioApplication.shared.isInputMuted { return "麦克风已静音，请先解除静音。" }
        if presentationRoot()?.traitCollection.sceneCaptureState == .active {
            return "没收到声音。如果 Mac 正在显示手机画面，请关闭 Device Hub 或镜像，再对着手机说话。"
        }
        return "没收到声音，请对着手机说话，并检查麦克风是否被遮挡。"
    }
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
        waitingForInput = false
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
        recordingURL = url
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

        speechProblem = "本机暂时无法转写普通话"
        var speech = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN"))
        if speech?.supportsOnDeviceRecognition == true && speech?.isAvailable == true {
            let permission = await withCheckedContinuation { c in
                SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0) }
            }
            guard current == generation else { return }
            if permission != .authorized {
                speech = nil
                speechProblem = "请在系统设置中允许语音识别"
            }
        } else { speech = nil }
        recognizer = speech
        let request: SFSpeechRecognitionRequest?
        if file != nil {
            guard speech != nil else { return end(speechProblem + "，可直接加入原音。") }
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
                status = speech == nil ? recordingStatus : "正在录音并转写普通话"
                timer = Task { [weak self] in
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .milliseconds(120))
                        guard !Task.isCancelled, let self, self.generation == current else { return }
                        let reading = writer.meter()
                        self.levels = Array(self.levels.dropFirst()) + [reading.level]
                        // 权限和采样时钟正常时，远程显示仍可能暂时送来全零。
                        // 保持采集，恢复输入后继续同一段录音。轻声也算有效输入。
                        let waiting = reading.seconds >= 2 && reading.silent
                        if waiting != self.waitingForInput {
                            self.waitingForInput = waiting
                            self.status = waiting ? self.inputAdvice : self.recordingStatus
                        }
                        guard self.seconds != reading.seconds else { continue }
                        self.seconds = reading.seconds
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
        recognize(speech, request: request, live: file == nil)
    }

    // 实时识别提前结束或漏掉整段时，只拿已关闭的原音补转一次。
    // 重试保留旧文字，直到新结果完整返回。旧请求的回调不能覆盖下一次转写。
    private func recognize(_ speech: SFSpeechRecognizer, request: SFSpeechRecognitionRequest, live: Bool) {
        let current = generation
        let keepText = !text.isEmpty
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = !keepText
        request.addsPunctuation = true
        task = speech.recognitionTask(with: request) { [weak self] result, error in
            Task { @MainActor in
                guard let self, self.generation == current, self.task != nil else { return }
                if let result, !result.bestTranscription.formattedString.isEmpty,
                   !keepText || (result.isFinal && error == nil) {
                    self.text = result.bestTranscription.formattedString
                }
                guard result?.isFinal == true || error != nil else { return }
                if self.listening {
                    self.sink?.stopRecognition()
                    self.task = nil
                    self.speechProblem = "停止后会从原音补转"
                    if !self.waitingForInput { self.status = self.recordingStatus }
                } else if live && (error != nil || self.text.isEmpty) {
                    self.transcribeFile()
                } else {
                    if error != nil {
                        self.end(self.text.isEmpty ? "本机转写失败，已保留原音。可以重新转写。" :
                            "转写中断，已保留原音和已有文字。")
                    } else {
                        self.end(self.text.isEmpty ? "未识别出文字，原音已保留。" : "转写完成，请核对文字。")
                    }
                }
            }
        }
        if !live {
            deadline = Task { [weak self] in
                try? await Task.sleep(for: .seconds(max(20, min(180, self?.seconds ?? 0))))
                guard !Task.isCancelled, let self, current == self.generation else { return }
                self.end("转写超时，已保留原音和已有文字。")
            }
        }
    }

    func transcribeFile() {
        guard let url = audioURL else { return }
        end("")
        guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
            return end("请在系统设置中允许语音识别，原音已保留。")
        }
        guard let speech = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")),
              speech.supportsOnDeviceRecognition, speech.isAvailable else {
            return end("本机暂时无法转写普通话，原音已保留。")
        }
        running = true
        recognizer = speech
        status = "正在从原音转写普通话…"
        recognize(speech, request: SFSpeechURLRecognitionRequest(url: url), live: false)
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
        ready = sink?.close() ?? false
        if let sink {
            let reading = sink.meter()
            seconds = max(1, reading.seconds)
            silentInput = !ready && reading.silent
            quiet = ready && sink.tooQuiet
        }
        waitingForInput = false
        sink = nil
        listening = false
    }

    func stop() {
        guard listening else { return }
        closeMic()
        guard ready else { return end("没有录到声音，请重试。") }
        guard task != nil else {
            if recognizer != nil { return transcribeFile() }
            return end(speechProblem + "，原音已保留。")
        }
        status = "正在补全最后一句…"
        let current = generation
        deadline = Task { [weak self] in
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled, let self, self.generation == current else { return }
            if self.text.isEmpty { self.transcribeFile() }
            else { self.end("已保留原音，请核对文字。") }
        }
    }

    func end(_ message: String) {
        generation = UUID()
        deadline?.cancel()
        deadline = nil
        closeMic()
        task?.cancel()
        task = nil
        recognizer = nil
        status = silentInput ? inputAdvice : message
        running = false
    }
}

// 与草稿、详情页共用播放器和输出提示，预览退出时释放会话。
@MainActor private struct OriginalAudio: View {
    let url: URL
    @State private var playback = Playback()
    @State private var state: Playback.State?
    @State private var seeking: Double?

    private func timestamp(_ seconds: Double) -> String {
        String(format: "%02d:%02d", Int(seconds) / 60, Int(seconds) % 60)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("原始录音", systemImage: "waveform").font(.headline)
            if let info = state, info.duration > 0 {
                HStack(spacing: 12) {
                    Button {
                        Haptic.tap.play()
                        state = playback.control(info.playing ? "pause" : "play")
                    } label: {
                        Image(systemName: info.playing ? "pause.circle.fill" : "play.circle.fill")
                            .font(.system(size: 42)).frame(width: 46, height: 46)
                    }.accessibilityLabel(info.playing ? "暂停录音" : "播放录音")
                    VStack {
                        Slider(value: Binding(get: { seeking ?? info.time }, set: { value in
                            if seeking != nil { seeking = value }
                            else { state = playback.control("seek", position: value) }
                        }), in: 0...info.duration) { editing in
                            if editing { seeking = info.time }
                            else if let value = seeking {
                                state = playback.control("seek", position: value)
                                seeking = nil
                            }
                        }.accessibilityLabel("录音进度")
                        HStack {
                            Text(timestamp(seeking ?? info.time))
                            Spacer()
                            Text(timestamp(max(1, info.duration)))
                        }.font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                    }
                }
                if info.playing {
                    Text(info.muted ? "媒体音量为零，请调高音量。" : "正在通过" + info.output + "播放")
                        .foregroundStyle(.secondary).font(.footnote)
                }
            } else {
                Text("暂时无法回听，可以先加入草稿。").font(.callout)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding()
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16))
        .onAppear {
            try? playback.prepare(url)
            state = playback.control("status")
        }
        .task(id: state?.playing) {
            while state?.playing == true {
                try? await Task.sleep(for: .milliseconds(200))
                guard !Task.isCancelled else { return }
                state = playback.control("status")
            }
        }
        .onDisappear { playback.close() }
    }
}

private struct VoiceSheet: View {
    // 与网页主按钮共用天蓝底和深色文字，停止录音保留系统红色。
    private let action = Color(red: 89/255, green: 200/255, blue: 250/255)
    private let onAction = Color(red: 5/255, green: 43/255, blue: 66/255)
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
                        if let url = model.audioURL {
                            OriginalAudio(url: url)
                        } else if model.listening {
                            Text(String(format: "%02d:%02d", model.seconds / 60, model.seconds % 60))
                                .font(.system(size: 48, weight: .medium, design: .rounded).monospacedDigit())
                                .foregroundStyle(Color.red)
                                .padding(.top, 22)
                            if !file {
                                HStack(spacing: 3) {
                                    ForEach(model.levels.indices, id: \.self) { index in
                                        Capsule().frame(height: 4 + 66 * CGFloat(model.levels[index]))
                                    }
                                }
                                .frame(height: 72)
                                .foregroundStyle(Color.red)
                                .accessibilityHidden(true)
                            }
                        } else if model.running {
                            ProgressView()
                        }
                        Label(model.status, systemImage: model.waitingForInput ? "mic.slash" : model.listening ? "mic.fill" : "info.circle")
                            .foregroundStyle(model.waitingForInput ? Color.orange : Color.secondary)
                            .multilineTextAlignment(.center)
                        if model.quiet {
                            Label("录到的声音很轻，请回听确认。", systemImage: "exclamationmark.triangle")
                                .foregroundStyle(.orange).font(.callout)
                        }
                        if !model.text.isEmpty || model.ready {
                            VStack(alignment: .leading, spacing: 10) {
                                Text("转写文字")
                                    .font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
                                if !model.text.isEmpty {
                                    Text(model.text).lineSpacing(5).textSelection(.enabled)
                                } else if model.running {
                                    ProgressView("正在转写…")
                                } else {
                                    Text("可以先保留原音，在草稿里补写文字。")
                                }
                                if model.ready && !model.running {
                                    Button("重新转写") { model.transcribeFile() }
                                        .frame(minHeight: 44)
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding()
                            .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16))
                        }
                    }.padding(.horizontal, 2)
                }
                Text("仅在本机转写，加入草稿后可校对文字。连接个人库后，保存时会同步原音。")
                    .font(.footnote).foregroundStyle(.secondary)
                if model.ready && !model.running {
                    Button {
                        model.end("")
                        Haptic.tap.play()
                        finish(model.payload)
                    } label: {
                        Label("加入草稿", systemImage: "checkmark").frame(maxWidth: .infinity)
                    }.buttonStyle(.borderedProminent).controlSize(.large)
                        .tint(action).foregroundStyle(onAction)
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
                        .tint(model.listening ? .red : action)
                        .foregroundStyle(model.listening ? .white : onAction)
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
