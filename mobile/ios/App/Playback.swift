import AVFoundation
import UIKit

// 录音用只录会话，回听要单独启用媒体播放，避免恢复网页默认会话后受静音键影响。
// 不覆盖系统选择的蓝牙、耳机或外放，不调整用户的媒体音量。
@MainActor final class Playback: NSObject, AVAudioPlayerDelegate {
    static let shared = Playback()
    private let session = AVAudioSession.sharedInstance()
    private var player: AVAudioPlayer?
    private var active = false
    private var ended = false
    private var failed = false

    override init() {
        super.init()
        NotificationCenter.default.addObserver(self, selector: #selector(pause),
            name: UIApplication.didEnterBackgroundNotification, object: nil)
    }

    @objc private func pause() {
        player?.pause()
        if active {
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            active = false
        }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in
            guard self.player === player else { return }
            ended = flag
            failed = !flag
            pause()
        }
    }

    private var output: String {
        switch session.currentRoute.outputs.first?.portType {
        case .builtInSpeaker: return "扬声器"
        case .builtInReceiver: return "听筒"
        case .headphones: return "耳机"
        case .bluetoothA2DP, .bluetoothHFP, .bluetoothLE: return "蓝牙"
        case .airPlay: return "隔空播放"
        case nil: return "无输出"
        default: return "外接设备"
        }
    }

    struct State: Encodable {
        let playing: Bool
        let time, duration: Double
        let output: String
        let muted: Bool
    }

    // 录完直接预览文件，不复制整段录音，也不自动播放。
    func prepare(_ url: URL) throws {
        close()
        player = try AVAudioPlayer(contentsOf: url)
        player?.delegate = self
    }

    func close() {
        pause()
        player = nil
        ended = false
        failed = false
    }

    func control(_ action: String, position: Double = 0) -> State? {
        do {
            guard let player, !failed else { pause(); return nil }
            switch action {
            case "play", "open":
                try session.setCategory(.playback, mode: .default)
                try session.setActive(true)
                active = true
                if ended || player.currentTime >= player.duration { player.currentTime = 0 }
                ended = false
                guard player.play() else { pause(); return nil }
            case "pause": pause()
            case "seek":
                ended = false
                player.currentTime = min(player.duration, max(0, position))
            case "status":
                if active && !player.isPlaying { pause() }
            default: return nil
            }
            return State(playing: player.isPlaying, time: ended ? player.duration : player.currentTime,
                         duration: player.duration, output: output, muted: session.outputVolume == 0)
        } catch {
            pause()
            return nil
        }
    }

    func perform(_ action: String, _ data: Data?, _ position: Double) -> String? {
        if action == "close" { close(); return "{}" }
        if action == "open" {
            close()
            guard let data else { return nil }
            player = try? AVAudioPlayer(data: data)
            player?.delegate = self
        }
        guard let state = control(action, position: position),
              let json = try? JSONEncoder().encode(state) else { return nil }
        return String(decoding: json, as: UTF8.self)
    }
}

@_cdecl("magpie_playback")
func playback(_ command: UnsafePointer<CChar>, _ bytes: UnsafePointer<UInt8>, _ size: Int,
              _ position: Double, _ ticket: UInt, _ callback: @escaping @convention(c) (UInt, UnsafePointer<CChar>?) -> Void) {
    let action = String(cString: command)
    let data = size > 0 ? Data(bytes: bytes, count: size) : nil
    Task { @MainActor in
        guard let value = Playback.shared.perform(action, data, position) else { callback(ticket, nil); return }
        value.withCString { callback(ticket, $0) }
    }
}
