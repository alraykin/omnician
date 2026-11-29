import AVFoundation
import Capacitor
import Foundation
import MediaPlayer
import UIKit

/// Native AVAudioSession, Now Playing, and licensed-sample decode.
/// Click/Drums still play through WKWebView Web Audio.
///
/// One `.playAndRecord` session for the whole app (speaker + A2DP + AirPlay,
/// never HFP `.allowBluetooth`). Category flips to `.playback` routed the Tesla
/// hands-free link at 16 kHz and froze WKWebView's AudioContext.
/// JS sets MediaMetadata title "Omnician" so WebKit does not publish the
/// webview origin ("localhost").
@objc(OmnicianAudioPlugin)
public class OmnicianAudioPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OmnicianAudioPlugin"
    public let jsName = "OmnicianAudio"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestMicPermission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getMicPermission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openAppSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setNowPlaying", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearNowPlaying", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "decodeSample", returnType: CAPPluginReturnPromise)
    ]

    private static weak var shared: OmnicianAudioPlugin?
    private static var observersReady = false
    private static var remotesReady = false
    private static var nowPlayingActive = false
    private static var sessionActive = false
    private static var lastEnsureAt: TimeInterval = 0
    private static var lastRouteIn = ""
    private static var lastRouteOut = ""

    public override func load() {
        Self.shared = self
        Self.activatePlayback()
        Self.installRemoteCommands()
    }

    @objc public static func activatePlayback() {
        do {
            try activate()
        } catch {
            NSLog("OmnicianAudio: %@", error.localizedDescription)
        }
        installSessionObservers()
    }

    /// Foreground / didBecomeActive: setActive only if the session dropped.
    /// Never re-setCategory or setPreferredInput here — those emit route-changes.
    @objc public static func ensureActive() {
        let now = Date().timeIntervalSince1970
        if now - lastEnsureAt < 0.25 { return }
        lastEnsureAt = now
        if sessionActive { return }
        do {
            try AVAudioSession.sharedInstance().setActive(true)
            sessionActive = true
            emitSession("setActive-playAndRecord")
        } catch {
            NSLog("OmnicianAudio: ensureActive %@", error.localizedDescription)
        }
    }

    @objc func setSession(_ call: CAPPluginCall) {
        let work = {
            do {
                try Self.activate()
                call.resolve(Self.sessionSnapshot())
            } catch {
                call.reject("Failed to set AVAudioSession", nil, error)
            }
        }
        if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) }
    }

    @objc func getSession(_ call: CAPPluginCall) {
        call.resolve(Self.sessionSnapshot())
    }

    @objc func getMicPermission(_ call: CAPPluginCall) {
        let status = Self.micPermissionStatus()
        call.resolve(["status": status, "granted": status == "granted"])
    }

    /// Shows the iOS system microphone prompt (NSMicrophoneUsageDescription).
    /// WKWebView getUserMedia does not always request this on its own.
    @objc func requestMicPermission(_ call: CAPPluginCall) {
        let finish: (Bool) -> Void = { granted in
            let work = {
                let status = granted ? "granted" : Self.micPermissionStatus()
                call.resolve([
                    "status": status == "undetermined" && !granted ? "denied" : status,
                    "granted": granted,
                ])
            }
            if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) }
        }
        let status = Self.micPermissionStatus()
        if status == "granted" {
            finish(true)
            return
        }
        if status == "denied" {
            finish(false)
            return
        }
        if #available(iOS 17.0, *) {
            AVAudioApplication.requestRecordPermission { granted in
                finish(granted)
            }
        } else {
            AVAudioSession.sharedInstance().requestRecordPermission { granted in
                finish(granted)
            }
        }
    }

    @objc func openAppSettings(_ call: CAPPluginCall) {
        guard let url = URL(string: UIApplication.openSettingsURLString) else {
            call.reject("no settings url")
            return
        }
        let work = {
            UIApplication.shared.open(url, options: [:]) { ok in
                call.resolve(["ok": ok])
            }
        }
        if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) }
    }

    static func micPermissionStatus() -> String {
        if #available(iOS 17.0, *) {
            switch AVAudioApplication.shared.recordPermission {
            case .granted: return "granted"
            case .denied: return "denied"
            case .undetermined: return "undetermined"
            @unknown default: return "undetermined"
            }
        }
        switch AVAudioSession.sharedInstance().recordPermission {
        case .granted: return "granted"
        case .denied: return "denied"
        case .undetermined: return "undetermined"
        @unknown default: return "undetermined"
        }
    }

    @objc func setNowPlaying(_ call: CAPPluginCall) {
        let title = call.getString("title") ?? "Omnician"
        let subtitle = call.getString("subtitle") ?? ""
        let playing = call.getBool("playing") ?? true
        Self.publishNowPlaying(title: title, subtitle: subtitle, playing: playing)
        call.resolve(["ok": true])
    }

    @objc func clearNowPlaying(_ call: CAPPluginCall) {
        Self.clearNowPlaying()
        call.resolve(["ok": true])
    }

    @objc func shareText(_ call: CAPPluginCall) {
        let text = call.getString("text") ?? ""
        let title = call.getString("title") ?? "Omnician audio log"
        let work = {
            let vc = UIActivityViewController(activityItems: [text], applicationActivities: nil)
            if let pop = vc.popoverPresentationController {
                let view = self.bridge?.viewController?.view
                pop.sourceView = view
                pop.sourceRect = view?.bounds ?? CGRect(x: 0, y: 0, width: 1, height: 1)
                pop.permittedArrowDirections = []
            }
            self.bridge?.viewController?.present(vc, animated: true) {
                call.resolve(["ok": true])
            }
        }
        if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) }
    }

    @objc func decodeSample(_ call: CAPPluginCall) {
        guard let base64 = call.getString("base64"), !base64.isEmpty else {
            call.reject("missing base64")
            return
        }
        let ext = Self.safeExt(call.getString("ext"))
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let result = try Self.decodeBytes(base64: base64, ext: ext)
                DispatchQueue.main.async { call.resolve(result) }
            } catch {
                DispatchQueue.main.async {
                    call.reject("decode failed", nil, error)
                }
            }
        }
    }

    @discardableResult
    static func activate() throws {
        lastEnsureAt = Date().timeIntervalSince1970
        let session = AVAudioSession.sharedInstance()
        // Never .allowBluetooth (HFP). Tesla / headset HFP pins the graph at 16 kHz.
        let options: AVAudioSession.CategoryOptions = [.defaultToSpeaker, .allowBluetoothA2DP, .allowAirPlay]
        let needsCategory = session.category != .playAndRecord
            || session.categoryOptions != options
            || session.mode != .default
        if needsCategory {
            do {
                try session.setCategory(.playAndRecord, mode: .default, options: options)
                emitSession("setCategory-playAndRecord")
            } catch {
                emitSession("setCategory-error")
                NSLog("OmnicianAudio: setCategory %@", error.localizedDescription)
                throw error
            }
        }
        if needsCategory || !sessionActive {
            do {
                try session.setActive(true)
                sessionActive = true
                emitSession("setActive-playAndRecord")
            } catch {
                emitSession("setActive-error")
                NSLog("OmnicianAudio: setActive(true) %@", error.localizedDescription)
                throw error
            }
        }
        preferBuiltInMic(session)
        rememberRoute(session.currentRoute)
    }

    static func currentInputIsBuiltIn(_ session: AVAudioSession) -> Bool {
        session.currentRoute.inputs.contains { $0.portType == .builtInMic }
    }

    static func preferBuiltInMic(_ session: AVAudioSession) {
        if currentInputIsBuiltIn(session) { return }
        guard let mic = session.availableInputs?.first(where: { $0.portType == .builtInMic }) else { return }
        if session.preferredInput?.uid == mic.uid { return }
        do {
            try session.setPreferredInput(mic)
            emitSession("preferredInput-builtInMic")
        } catch {
            emitSession("preferredInput-error")
            NSLog("OmnicianAudio: setPreferredInput %@", error.localizedDescription)
        }
    }

    static func routeIsHfp(_ session: AVAudioSession) -> Bool {
        let ports = session.currentRoute.inputs + session.currentRoute.outputs
        return ports.contains { $0.portType == .bluetoothHFP || $0.portType == .bluetoothLE }
    }

    static func publishNowPlaying(title: String, subtitle: String, playing: Bool) {
        let apply = {
            nowPlayingActive = true
            UIApplication.shared.beginReceivingRemoteControlEvents()
            installRemoteCommands()
            var info: [String: Any] = [
                MPMediaItemPropertyTitle: title,
                MPMediaItemPropertyArtist: subtitle,
                MPMediaItemPropertyAlbumTitle: "Omnician",
                MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0,
                MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
                MPNowPlayingInfoPropertyIsLiveStream: true,
            ]
            if let image = artworkImage() {
                info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
            }
            MPNowPlayingInfoCenter.default().nowPlayingInfo = info
            NSLog("OmnicianAudio: nowPlaying title=%@", title)
        }
        if Thread.isMainThread { apply() } else { DispatchQueue.main.async(execute: apply) }
    }

    @objc public static func clearNowPlaying() {
        let apply = {
            nowPlayingActive = false
            let center = MPNowPlayingInfoCenter.default()
            if var info = center.nowPlayingInfo {
                info[MPNowPlayingInfoPropertyPlaybackRate] = 0.0
                center.nowPlayingInfo = info
            }
            if #available(iOS 13.0, *) {
                center.playbackState = .stopped
            }
            center.nowPlayingInfo = nil
            NSLog("OmnicianAudio: nowPlaying=nil")
        }
        if Thread.isMainThread { apply() } else { DispatchQueue.main.async(execute: apply) }
    }

    static func sessionSnapshot() -> [String: Any] {
        let session = AVAudioSession.sharedInstance()
        let route = session.currentRoute
        let inputs = route.inputs.map { $0.portName }.joined(separator: ",")
        let outputs = route.outputs.map { $0.portName }.joined(separator: ",")
        let inputTypes = route.inputs.map { $0.portType.rawValue }.joined(separator: ",")
        let outputTypes = route.outputs.map { $0.portType.rawValue }.joined(separator: ",")
        return [
            "category": shortCategory(session.category),
            "mode": shortMode(session.mode),
            "options": optionNames(session.categoryOptions),
            "sampleRate": session.sampleRate,
            "ioBufferDuration": session.ioBufferDuration,
            "inputs": inputs,
            "outputs": outputs,
            "inputTypes": inputTypes,
            "outputTypes": outputTypes,
            "hfp": routeIsHfp(session),
            "otherAudioPlaying": session.isOtherAudioPlaying,
            "nowPlaying": nowPlayingActive,
        ]
    }

    private static func shortMode(_ mode: AVAudioSession.Mode) -> String {
        switch mode {
        case .default: return "default"
        case .measurement: return "measurement"
        case .voiceChat: return "voiceChat"
        case .gameChat: return "gameChat"
        case .videoRecording: return "videoRecording"
        case .videoChat: return "videoChat"
        case .spokenAudio: return "spokenAudio"
        default: return mode.rawValue
        }
    }

    private static func shortCategory(_ category: AVAudioSession.Category) -> String {
        switch category {
        case .playAndRecord: return "playAndRecord"
        case .playback: return "playback"
        case .ambient: return "ambient"
        case .soloAmbient: return "soloAmbient"
        case .record: return "record"
        case .multiRoute: return "multiRoute"
        default: return category.rawValue
        }
    }

    private static func optionNames(_ options: AVAudioSession.CategoryOptions) -> String {
        var names: [String] = []
        if options.contains(.mixWithOthers) { names.append("mixWithOthers") }
        if options.contains(.defaultToSpeaker) { names.append("defaultToSpeaker") }
        if options.contains(.allowBluetooth) { names.append("allowBluetooth") }
        if options.contains(.allowBluetoothA2DP) { names.append("allowBluetoothA2DP") }
        if options.contains(.allowAirPlay) { names.append("allowAirPlay") }
        if options.contains(.duckOthers) { names.append("duckOthers") }
        return names.isEmpty ? "none" : names.joined(separator: ",")
    }

    private static func artworkImage() -> UIImage? {
        let bundle = Bundle.main
        let paths = [
            ("omnician-icon-512", "public/brand"),
            ("omnician-icon-512", "brand"),
            ("AppIcon-512@2x", nil),
        ]
        for (name, sub) in paths {
            if let url = bundle.url(forResource: name, withExtension: "png", subdirectory: sub),
               let data = try? Data(contentsOf: url),
               let image = UIImage(data: data) {
                return image
            }
        }
        return UIImage(named: "AppIcon")
    }

    private static func installRemoteCommands() {
        let remote = MPRemoteCommandCenter.shared()
        remote.nextTrackCommand.isEnabled = false
        remote.previousTrackCommand.isEnabled = false
        remote.skipForwardCommand.isEnabled = false
        remote.skipBackwardCommand.isEnabled = false
        remote.changePlaybackPositionCommand.isEnabled = false
        remote.nextTrackCommand.removeTarget(nil)
        remote.previousTrackCommand.removeTarget(nil)
        remote.skipForwardCommand.removeTarget(nil)
        remote.skipBackwardCommand.removeTarget(nil)
        remote.changePlaybackPositionCommand.removeTarget(nil)

        if remotesReady { return }
        remotesReady = true
        remote.playCommand.isEnabled = true
        remote.pauseCommand.isEnabled = true
        remote.togglePlayPauseCommand.isEnabled = true
        remote.stopCommand.isEnabled = true
        remote.playCommand.addTarget { _ in
            emitRemote("play")
            return .success
        }
        remote.pauseCommand.addTarget { _ in
            emitRemote("pause")
            return .success
        }
        remote.togglePlayPauseCommand.addTarget { _ in
            emitRemote("toggle")
            return .success
        }
        remote.stopCommand.addTarget { _ in
            emitRemote("stop")
            return .success
        }
    }

    private static func emitRemote(_ action: String) {
        shared?.notifyListeners("remote", data: ["action": action])
    }

    private static func emitSession(_ event: String, extra: [String: Any] = [:]) {
        NSLog("OmnicianAudio: session %@", event)
        var data: [String: Any] = ["event": event]
        extra.forEach { data[$0.key] = $0.value }
        shared?.notifyListeners("session", data: data)
    }

    private static func portNames(_ ports: [AVAudioSessionPortDescription]) -> String {
        ports.map { $0.portName }.joined(separator: ",")
    }

    private static func reasonName(_ reason: AVAudioSession.RouteChangeReason) -> String {
        switch reason {
        case .unknown: return "unknown"
        case .newDeviceAvailable: return "newDeviceAvailable"
        case .oldDeviceUnavailable: return "oldDeviceUnavailable"
        case .categoryChange: return "categoryChange"
        case .override: return "override"
        case .wakeFromSleep: return "wakeFromSleep"
        case .noSuitableRouteForCategory: return "noSuitableRouteForCategory"
        case .routeConfigurationChange: return "routeConfigurationChange"
        @unknown default: return "reason-\(reason.rawValue)"
        }
    }

    private static func rememberRoute(_ route: AVAudioSessionRouteDescription) {
        lastRouteIn = portNames(route.inputs)
        lastRouteOut = portNames(route.outputs)
    }

    private static func handleRouteChange(_ note: Notification) {
        let reasonRaw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt ?? 0
        let reason = AVAudioSession.RouteChangeReason(rawValue: reasonRaw) ?? .unknown
        let previous = note.userInfo?[AVAudioSessionRouteChangePreviousRouteKey] as? AVAudioSessionRouteDescription
        let live = AVAudioSession.sharedInstance()
        let oldIn = previous.map { portNames($0.inputs) } ?? lastRouteIn
        let oldOut = previous.map { portNames($0.outputs) } ?? lastRouteOut
        let newIn = portNames(live.currentRoute.inputs)
        let newOut = portNames(live.currentRoute.outputs)
        let extra: [String: Any] = [
            "reason": reasonName(reason),
            "oldIn": oldIn,
            "newIn": newIn,
            "oldOut": oldOut,
            "newOut": newOut,
        ]
        let samePorts = oldIn == newIn && oldOut == newOut
        rememberRoute(live.currentRoute)
        if samePorts {
            NSLog(
                "OmnicianAudio: skipped no-op route change reason=%@ in=%@->%@ out=%@->%@",
                reasonName(reason), oldIn, newIn, oldOut, newOut
            )
            var skip = extra
            skip["skipped"] = true
            emitSession("route-skip", extra: skip)
            return
        }
        if !currentInputIsBuiltIn(live) {
            preferBuiltInMic(live)
        }
        emitSession("route-change", extra: extra)
    }

    private static func installSessionObservers() {
        if observersReady { return }
        observersReady = true
        let session = AVAudioSession.sharedInstance()
        let nc = NotificationCenter.default
        nc.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            if raw == AVAudioSession.InterruptionType.began.rawValue {
                sessionActive = false
                emitSession("interrupt-began")
                return
            }
            if raw == AVAudioSession.InterruptionType.ended.rawValue {
                let optionsRaw = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
                let shouldResume = AVAudioSession.InterruptionOptions(rawValue: optionsRaw).contains(.shouldResume)
                emitSession("interrupt-ended")
                if !sessionActive {
                    do {
                        try AVAudioSession.sharedInstance().setActive(true)
                        sessionActive = true
                        emitSession("setActive-playAndRecord")
                    } catch {
                        NSLog("OmnicianAudio: interrupt-ended setActive %@", error.localizedDescription)
                    }
                }
                let live = AVAudioSession.sharedInstance()
                if !currentInputIsBuiltIn(live) {
                    preferBuiltInMic(live)
                }
                if shouldResume {
                    emitSession("interrupt-resume")
                }
            }
        }
        nc.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) { note in
            handleRouteChange(note)
        }
        nc.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
            ensureActive()
        }
        nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            ensureActive()
        }
    }

    private static func safeExt(_ raw: String?) -> String {
        let trimmed = (raw ?? "m4a").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if trimmed == "m4a" || trimmed == "mp4" || trimmed == "aac" { return "m4a" }
        if trimmed == "mp3" { return "mp3" }
        if trimmed == "wav" || trimmed == "wave" { return "wav" }
        if trimmed == "aif" || trimmed == "aiff" { return "aiff" }
        if trimmed == "caf" { return "caf" }
        return "m4a"
    }

    private static func decodeBytes(base64: String, ext: String) throws -> [String: Any] {
        guard let data = Data(base64Encoded: base64) else {
            throw NSError(domain: "OmnicianAudio", code: 1, userInfo: [NSLocalizedDescriptionKey: "invalid base64"])
        }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("omnician-decode-\(UUID().uuidString).\(ext)")
        try data.write(to: url, options: .atomic)
        defer { try? FileManager.default.removeItem(at: url) }

        let file = try AVAudioFile(forReading: url)
        let format = file.processingFormat
        let frames = AVAudioFrameCount(file.length)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) else {
            throw NSError(domain: "OmnicianAudio", code: 2, userInfo: [NSLocalizedDescriptionKey: "pcm buffer"])
        }
        try file.read(into: buffer)

        let channelCount = Int(format.channelCount)
        let frameLength = Int(buffer.frameLength)
        guard channelCount > 0, frameLength > 0, let channels = buffer.floatChannelData else {
            throw NSError(domain: "OmnicianAudio", code: 3, userInfo: [NSLocalizedDescriptionKey: "empty pcm"])
        }

        var interleaved = [Float](repeating: 0, count: frameLength * channelCount)
        for i in 0..<frameLength {
            for c in 0..<channelCount {
                interleaved[i * channelCount + c] = channels[c][i]
            }
        }
        let pcm = interleaved.withUnsafeBufferPointer { Data(buffer: $0) }
        return [
            "sampleRate": format.sampleRate,
            "numberOfChannels": channelCount,
            "length": frameLength,
            "pcmBase64": pcm.base64EncodedString()
        ]
    }
}
