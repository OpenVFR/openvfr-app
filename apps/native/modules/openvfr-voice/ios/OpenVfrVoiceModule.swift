import AVFoundation
import ExpoModulesCore

/// Spoken alerts: an attention tone followed by a phrase from AVSpeechSynthesizer, with no third-party library and no audio files (the
/// tones are generated here). The phrases and the queue are built in JS (@open-vfr/shared/voiceAlerts); this plays one item at a time.
///
/// The audio session is `.playback` / `.voicePrompt` with `.duckOthers` and `.interruptSpokenAudioAndMixWithOthers`, made active only
/// while an item plays: music or another app's audio is lowered (spoken audio such as a podcast pauses) and comes back afterwards, and
/// the silent switch does not mute a warning. Speaking from the background needs `audio` in UIBackgroundModes (app.json); the app is
/// kept running there during a flight by the background location session.
/// NOTE: written without a Mac to compile it on; the Android side is the one that has been built and tried.
public class OpenVfrVoiceModule: Module {
  private let player = VoicePlayer()

  public func definition() -> ModuleDefinition {
    Name("OpenVfrVoice")

    // Plays `tone` ("urgent" | "caution" | "info"), then speaks `text` (may be empty). Resolves when done, stopped, or given up on.
    AsyncFunction("speak") { (text: String, tone: String, urgent: Bool, voiceId: String?, promise: Promise) in
      self.player.enqueueFromJs(text: text, tone: tone, urgent: urgent, voiceId: voiceId) { promise.resolve(nil) }
    }.runOnQueue(.main)

    Function("stop") {
      DispatchQueue.main.async { self.player.stop() }
    }

    // GPS-lost watchdog: (re)starts the countdown; when `ms` passes without another arm, plays `tone` and speaks `text` once.
    // Native, like on Android, so it does not depend on JS timers in the background.
    Function("armGpsLost") { (ms: Double, text: String, tone: String, voiceId: String?) in
      DispatchQueue.main.async { self.player.armGpsLost(ms: ms, text: text, tone: tone, voiceId: voiceId) }
    }

    Function("disarmGpsLost") {
      DispatchQueue.main.async { self.player.disarmGpsLost() }
    }

    // English voices installed on the device, best first. All iOS voices work offline once installed.
    AsyncFunction("voices") { () -> [[String: Any]] in
      return VoicePlayer.englishVoices().map { v in
        [
          "id": v.identifier,
          "name": v.name,
          "language": v.language,
          "quality": v.quality.rawValue >= AVSpeechSynthesisVoiceQuality.enhanced.rawValue ? "high" : "normal",
        ]
      }
    }
  }
}

final class VoicePlayer: NSObject, AVSpeechSynthesizerDelegate, AVAudioPlayerDelegate {
  private let synth = AVSpeechSynthesizer()
  private var tonePlayer: AVAudioPlayer?
  private var utterance: AVSpeechUtterance?
  private var pending: (text: String, urgent: Bool, voiceId: String?)?
  private var done: (() -> Void)?
  /// Bumped per item: a watchdog of an earlier item does nothing.
  private var itemSeq = 0
  /// The automatic voice (best English voice installed), resolved once: listing all voices is not free.
  private var automaticVoice: AVSpeechSynthesisVoice?
  /// An item (tone + phrase) not finished by then is given up on, so the JS queue never stalls.
  private static let watchdogSeconds: Double = 15

  override init() {
    super.init()
    synth.delegate = self
    synth.usesApplicationAudioSession = true
    // An interruption (phone call, Siri) pauses the tone player without a finish callback: end the item instead.
    NotificationCenter.default.addObserver(
      self, selector: #selector(onInterruption(_:)), name: AVAudioSession.interruptionNotification, object: nil)
  }

  @objc private func onInterruption(_ note: Notification) {
    guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
          AVAudioSession.InterruptionType(rawValue: raw) == .began else { return }
    DispatchQueue.main.async { self.finish() }
  }

  /// Main thread.
  func speak(text: String, tone: String, urgent: Bool, voiceId: String?, completion: @escaping () -> Void) {
    finish()  // one item at a time; the JS queue does not overlap them, this only guards
    done = completion
    itemSeq += 1
    let seq = itemSeq
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.watchdogSeconds) { [weak self] in
      guard let self = self, self.itemSeq == seq, self.done != nil else { return }
      NSLog("[OpenVfrVoice] item did not finish, giving up")
      self.finish()
    }
    pending = (text, urgent, voiceId)
    activateSession()
    if let data = Self.toneWav(tone), let p = try? AVAudioPlayer(data: data) {
      p.delegate = self
      tonePlayer = p
      if p.play() { return }
      tonePlayer = nil
    }
    speakPending()
  }

  func stop() {
    finish()
  }

  private var lostWork: DispatchWorkItem?
  /// The GPS-lost message is playing: a JS item waits for it instead of cutting it off.
  private var playingLost = false
  private var afterLost: (() -> Void)?

  /// A JS queue item: waits while the GPS-lost message plays.
  func enqueueFromJs(text: String, tone: String, urgent: Bool, voiceId: String?, completion: @escaping () -> Void) {
    if playingLost {
      afterLost = { [weak self] in self?.speak(text: text, tone: tone, urgent: urgent, voiceId: voiceId, completion: completion) }
    } else {
      speak(text: text, tone: tone, urgent: urgent, voiceId: voiceId, completion: completion)
    }
  }

  func armGpsLost(ms: Double, text: String, tone: String, voiceId: String?) {
    lostWork?.cancel()
    let work = DispatchWorkItem { [weak self] in
      NSLog("[OpenVfrVoice] GPS lost: no fix within the armed time")
      guard let self = self else { return }
      self.speak(text: text, tone: tone, urgent: true, voiceId: voiceId) { [weak self] in
        guard let self = self else { return }
        self.playingLost = false
        let next = self.afterLost
        self.afterLost = nil
        next?()
      }
      self.playingLost = true
    }
    lostWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + ms / 1000, execute: work)
  }

  func disarmGpsLost() {
    lostWork?.cancel()
    lostWork = nil
  }

  private func speakPending() {
    guard let item = pending, !item.text.trimmingCharacters(in: .whitespaces).isEmpty else {
      finish()
      return
    }
    pending = nil
    let u = AVSpeechUtterance(string: item.text)
    u.voice = voice(for: item.voiceId)
    u.pitchMultiplier = item.urgent ? 1.15 : 1.0
    u.rate = AVSpeechUtteranceDefaultSpeechRate
    utterance = u
    synth.speak(u)
  }

  private func finish() {
    tonePlayer?.stop()
    tonePlayer = nil
    pending = nil
    let wasSpeaking = utterance != nil
    utterance = nil
    if wasSpeaking { synth.stopSpeaking(at: .immediate) }
    let d = done
    done = nil
    if d != nil { deactivateSession() }
    d?()
  }

  // MARK: delegates

  func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    DispatchQueue.main.async {
      guard player === self.tonePlayer else { return }
      self.tonePlayer = nil
      self.speakPending()
    }
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    DispatchQueue.main.async { if utterance === self.utterance { self.utterance = nil; self.finish() } }
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    DispatchQueue.main.async { if utterance === self.utterance { self.utterance = nil; self.finish() } }
  }

  // MARK: audio session

  private func activateSession() {
    let s = AVAudioSession.sharedInstance()
    do {
      try s.setCategory(.playback, mode: .voicePrompt, options: [.duckOthers, .interruptSpokenAudioAndMixWithOthers])
      try s.setActive(true)
    } catch {
      NSLog("[OpenVfrVoice] audio session: \(error)")
    }
  }

  private func deactivateSession() {
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  // MARK: voices

  static func englishVoices() -> [AVSpeechSynthesisVoice] {
    func region(_ v: AVSpeechSynthesisVoice) -> Int { v.language == "en-GB" ? 0 : v.language == "en-US" ? 1 : 2 }
    return AVSpeechSynthesisVoice.speechVoices()
      .filter { $0.language.hasPrefix("en") }
      .sorted { a, b in
        if a.quality.rawValue != b.quality.rawValue { return a.quality.rawValue > b.quality.rawValue }
        if region(a) != region(b) { return region(a) < region(b) }
        return a.name < b.name
      }
  }

  private func voice(for id: String?) -> AVSpeechSynthesisVoice? {
    if let id = id, !id.isEmpty, let v = AVSpeechSynthesisVoice(identifier: id) { return v }
    if automaticVoice == nil { automaticVoice = Self.englishVoices().first ?? AVSpeechSynthesisVoice(language: "en-GB") }
    return automaticVoice
  }

  // MARK: tones

  private static let sampleRate = 22_050

  /// (frequency Hz, duration ms) segments; 0 Hz is silence. Same tones as on Android.
  private static let tones: [String: [(Double, Int)]] = [
    "urgent": [(988, 110), (0, 50), (988, 110), (0, 50), (988, 110), (0, 80)],
    "caution": [(784, 140), (0, 30), (587, 180), (0, 80)],
    "info": [(659, 160), (0, 80)],
  ]

  /// A 16-bit mono WAV file in memory, with short fades so the beeps do not click; nil for an unknown name.
  static func toneWav(_ name: String) -> Data? {
    guard let segs = tones[name] else { return nil }
    var samples: [Int16] = []
    for (hz, ms) in segs {
      let n = ms * sampleRate / 1000
      let fade = min(n / 2, sampleRate / 200)
      for k in 0..<n {
        if hz <= 0 { samples.append(0); continue }
        let env = k < fade ? Double(k) / Double(fade) : k > n - fade ? Double(n - k) / Double(fade) : 1.0
        samples.append(Int16(sin(2 * Double.pi * hz * Double(k) / Double(sampleRate)) * env * 0.6 * Double(Int16.max)))
      }
    }
    var data = Data()
    func u32(_ v: UInt32) { var x = v.littleEndian; data.append(Data(bytes: &x, count: 4)) }
    func u16(_ v: UInt16) { var x = v.littleEndian; data.append(Data(bytes: &x, count: 2)) }
    let byteCount = UInt32(samples.count * 2)
    data.append("RIFF".data(using: .ascii)!); u32(36 + byteCount)
    data.append("WAVE".data(using: .ascii)!)
    data.append("fmt ".data(using: .ascii)!); u32(16); u16(1); u16(1); u32(UInt32(sampleRate)); u32(UInt32(sampleRate * 2)); u16(2); u16(16)
    data.append("data".data(using: .ascii)!); u32(byteCount)
    samples.withUnsafeBufferPointer { buf in
      for s in buf { var x = s.littleEndian; data.append(Data(bytes: &x, count: 2)) }
    }
    return data
  }
}
