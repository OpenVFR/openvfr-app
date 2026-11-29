package expo.modules.openvfrvoice

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Locale
import kotlin.math.PI
import kotlin.math.min
import kotlin.math.sin

/**
 * Spoken alerts: an attention tone followed by a phrase from the system speech engine (TextToSpeech), with no third-party library and
 * no audio files (the tones are generated here). The phrases and the queue are built in JS (@open-vfr/shared/voiceAlerts); this plays
 * one item at a time and resolves when it is done.
 *
 * Audio is "navigation guidance" (USAGE_ASSISTANCE_NAVIGATION_GUIDANCE): it follows the media volume, goes to wired or Bluetooth audio
 * like a navigation prompt, and asks for transient focus with ducking, so music or another app's audio is lowered while it speaks and
 * comes back afterwards. It plays from the background as long as the process runs, which during a flight the location foreground
 * service guarantees.
 */
class OpenVfrVoiceModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var tts: TextToSpeech? = null
  private var ttsReady = false
  /** When the last engine start failed (0 = never): retried after INIT_RETRY_MS, so an engine that was updating comes back. */
  private var ttsFailedAt = 0L
  /** Bumped per engine start: a late onInit of an engine given up on (INIT_TIMEOUT_MS) is ignored. */
  private var initGen = 0
  private val waitingForInit = mutableListOf<() -> Unit>()
  private var focusRequest: AudioFocusRequest? = null
  private var track: AudioTrack? = null
  /** What is playing: a JS speak() promise, or LOST_ITEM for the GPS-lost watchdog's own item. */
  private var current: Any? = null
  /** GPS-lost watchdog: speaks `lostText` once if not re-armed (by a fix) within the armed time. A native timer, because JS timers
   *  do not run while the app is in the background, and with no fixes there is no event to wake JS either. */
  private var afterLost: (() -> Unit)? = null
  private var lostText = ""
  private var lostTone = "urgent"
  private var lostVoiceId: String? = null
  private val lostRunnable = Runnable {
    Log.w(TAG, "GPS lost: no fix within the armed time")
    startItem(lostText, lostTone, true, lostVoiceId, LOST_ITEM)
  }
  /** Utterance id counter. Bumped by finish() too, so a late onStop/onDone of a stopped utterance never matches the next item. */
  private var utteranceSeq = 0
  private var selectedVoice: String? = null

  private val attributes: AudioAttributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
    .build()

  override fun definition() = ModuleDefinition {
    Name("OpenVfrVoice")

    // Plays `tone` ("urgent" | "caution" | "info"), then speaks `text` (may be empty). Resolves when done, also when the engine is
    // missing (then only the tone plays), the item was stopped, or the watchdog gave up on it. `urgent` raises the pitch a little.
    AsyncFunction("speak") { text: String, tone: String, urgent: Boolean, voiceId: String?, promise: Promise ->
      main.post {
        // The GPS-lost message is not cut off by the queue: the next JS item waits for it.
        if (current === LOST_ITEM) afterLost = { startItem(text, tone, urgent, voiceId, promise) }
        else startItem(text, tone, urgent, voiceId, promise)
      }
    }

    // Stops what is playing (its promise resolves) and releases the audio focus.
    Function("stop") {
      main.post { finish() }
    }

    // GPS-lost watchdog: (re)starts the countdown; when `ms` passes without another arm, plays `tone` and speaks `text` once.
    Function("armGpsLost") { ms: Double, text: String, tone: String, voiceId: String? ->
      main.post {
        lostText = text; lostTone = tone; lostVoiceId = voiceId
        main.removeCallbacks(lostRunnable)
        main.postDelayed(lostRunnable, ms.toLong())
      }
    }

    Function("disarmGpsLost") {
      main.post { main.removeCallbacks(lostRunnable) }
    }

    // English voices that work offline: [{ id, name, language, quality: "high" | "normal" }].
    AsyncFunction("voices") { promise: Promise ->
      main.post {
        withEngine { engine ->
          promise.resolve(if (engine == null) emptyList<Map<String, Any>>() else offlineEnglishVoices(engine).map { v ->
            mapOf(
              "id" to v.name,
              "name" to v.name,
              "language" to v.locale.toLanguageTag(),
              "quality" to if (v.quality >= Voice.QUALITY_HIGH) "high" else "normal",
            )
          })
        }
      }
    }

    OnDestroy {
      main.post {
        main.removeCallbacks(lostRunnable)
        finish()
        shutdownEngine()
      }
    }
  }

  // ── Engine ──────────────────────────────────────────────────────────────

  /** Runs `block` with a ready engine, or null when there is none. Main thread. */
  private fun withEngine(block: (TextToSpeech?) -> Unit) {
    if (ttsReady) return block(tts)
    if (ttsFailedAt != 0L && SystemClock.elapsedRealtime() - ttsFailedAt < INIT_RETRY_MS) return block(null)
    waitingForInit.add { block(if (ttsReady) tts else null) }
    if (tts != null) return  // already starting
    val ctx = appContext.reactContext ?: return onInit(TextToSpeech.ERROR, initGen)
    val gen = ++initGen
    val listener = TextToSpeech.OnInitListener { status -> main.post { onInit(status, gen) } }
    // The Google engine has the best offline voices; fall back to the device default.
    tts = try {
      TextToSpeech(ctx, listener, "com.google.android.tts")
    } catch (e: Exception) {
      try { TextToSpeech(ctx, listener) } catch (e2: Exception) { null }
    }
    if (tts == null) return onInit(TextToSpeech.ERROR, gen)
    // An engine that never answers (stuck bind) must not hold every caller forever.
    main.postDelayed({ if (gen == initGen && !ttsReady && tts != null) onInit(TextToSpeech.ERROR, gen) }, INIT_TIMEOUT_MS)
  }

  private fun onInit(status: Int, gen: Int) {
    if (gen != initGen) return
    val engine = tts
    if (status == TextToSpeech.SUCCESS && engine != null) {
      engine.setAudioAttributes(attributes)
      engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}
        override fun onDone(utteranceId: String?) { main.post { endIfCurrent(utteranceId) } }
        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) { main.post { endIfCurrent(utteranceId) } }
        override fun onError(utteranceId: String?, errorCode: Int) { main.post { endIfCurrent(utteranceId) } }
        override fun onStop(utteranceId: String?, interrupted: Boolean) { main.post { endIfCurrent(utteranceId) } }
      })
      ttsReady = true
      ttsFailedAt = 0L
      selectedVoice = null
    } else {
      ttsFailedAt = SystemClock.elapsedRealtime()
      initGen++
      try { tts?.shutdown() } catch (_: Exception) {}
      tts = null
      ttsReady = false
    }
    val waiting = waitingForInit.toList()
    waitingForInit.clear()
    waiting.forEach { it() }
  }

  /** The engine went away (speak failed): drop it, the next item starts a new one. */
  private fun shutdownEngine() {
    initGen++
    try { tts?.shutdown() } catch (_: Exception) {}
    tts = null
    ttsReady = false
    selectedVoice = null
  }

  private fun endIfCurrent(utteranceId: String?) {
    if (utteranceId == "u$utteranceSeq") finish()
  }

  private fun offlineEnglishVoices(engine: TextToSpeech): List<Voice> =
    (try { engine.voices } catch (e: Exception) { null } ?: emptySet())
      .filter { it.locale.language == "en" && !it.isNetworkConnectionRequired && it.quality >= Voice.QUALITY_NORMAL &&
        !it.features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) }
      .sortedWith(compareByDescending<Voice> { it.quality }.thenBy { if (it.locale.country == "GB") 0 else if (it.locale.country == "US") 1 else 2 }.thenBy { it.name })

  /** The pilot's voice if set and present, else the best offline English voice. */
  private fun applyVoice(engine: TextToSpeech, voiceId: String?) {
    val want = voiceId?.takeIf { it.isNotEmpty() } ?: ""
    if (selectedVoice == want) return
    val voices = offlineEnglishVoices(engine)
    val v = voices.firstOrNull { it.name == want } ?: voices.firstOrNull()
    if (v != null) engine.voice = v else engine.language = Locale.UK
    selectedVoice = want
  }

  // ── Playback ────────────────────────────────────────────────────────────

  private fun startItem(text: String, tone: String, urgent: Boolean, voiceId: String?, promise: Any) {
    finish()  // one item at a time; the JS queue does not overlap them, this only guards
    current = promise
    // Watchdog: whatever happens below (an engine that never calls back, a dead audio track), the item ends and the JS queue goes on.
    main.postDelayed({ if (current === promise) { Log.w(TAG, "item did not finish, giving up"); finish() } }, WATCHDOG_MS)
    try {
      requestFocus()
      val pcm = toneSamples(tone)
      if (pcm == null) {
        speakText(text, urgent, voiceId)
        return
      }
      val t = AudioTrack.Builder()
        .setAudioAttributes(attributes)
        .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(SAMPLE_RATE)
          .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
        .setTransferMode(AudioTrack.MODE_STATIC)
        .setBufferSizeInBytes(pcm.size * 2)
        .build()
      track = t
      t.write(pcm, 0, pcm.size)
      t.play()
      main.postDelayed({
        if (current !== promise) return@postDelayed
        releaseTrack()
        speakText(text, urgent, voiceId)
      }, pcm.size * 1000L / SAMPLE_RATE + 60)
    } catch (e: Exception) {
      Log.w(TAG, "could not play: ${e.message}")
      // No tone: still try the words; if that fails too, finish() resolves the item.
      releaseTrack()
      try { speakText(text, urgent, voiceId) } catch (e2: Exception) { finish() }
    }
  }

  private fun speakText(text: String, urgent: Boolean, voiceId: String?) {
    if (text.isBlank()) { finish(); return }
    val p = current
    withEngine { engine ->
      if (current !== p) return@withEngine
      if (engine == null) { finish(); return@withEngine }
      try {
        applyVoice(engine, voiceId)
        engine.setPitch(if (urgent) 1.15f else 1.0f)
        engine.setSpeechRate(1.0f)
        utteranceSeq += 1
        if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, Bundle(), "u$utteranceSeq") != TextToSpeech.SUCCESS) {
          shutdownEngine()
          finish()
        }
      } catch (e: Exception) {
        Log.w(TAG, "speech engine failed: ${e.message}")
        shutdownEngine()
        finish()
      }
    }
  }

  private fun finish() {
    utteranceSeq += 1  // late callbacks of what is stopped here must not end the next item
    releaseTrack()
    if (ttsReady) try { tts?.stop() } catch (_: Exception) {}
    abandonFocus()
    val p = current
    current = null
    (p as? Promise)?.resolve(null)
    val next = afterLost
    afterLost = null
    next?.invoke()
  }

  private fun releaseTrack() {
    track?.let { try { it.stop() } catch (_: Exception) {}; it.release() }
    track = null
  }

  private fun audioManager(): AudioManager? =
    appContext.reactContext?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager

  private fun requestFocus() {
    val am = audioManager() ?: return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        .setAudioAttributes(attributes)
        .setOnAudioFocusChangeListener { }
        .build()
      am.requestAudioFocus(req)
      focusRequest = req
    } else {
      @Suppress("DEPRECATION")
      am.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
    }
  }

  private fun abandonFocus() {
    val am = audioManager() ?: return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      focusRequest?.let { am.abandonAudioFocusRequest(it) }
      focusRequest = null
    } else {
      @Suppress("DEPRECATION")
      am.abandonAudioFocus(null)
    }
  }

  companion object {
    const val SAMPLE_RATE = 22_050
    /** Marks the GPS-lost watchdog's item (no JS promise behind it). */
    private val LOST_ITEM = Any()
    private const val TAG = "OpenVfrVoice"
    /** An item (tone + phrase) that has not finished by then is given up on. Phrases are a few seconds. */
    const val WATCHDOG_MS = 15_000L
    /** An engine that has not answered its start by then counts as failed. */
    const val INIT_TIMEOUT_MS = 8_000L
    /** After a failed engine start, try again at the next item after this long. */
    const val INIT_RETRY_MS = 60_000L

    /** (frequency Hz, duration ms) segments; 0 Hz is silence. */
    private val TONES: Map<String, List<Pair<Double, Int>>> = mapOf(
      // Three quick high beeps: hard to miss over engine noise.
      "urgent" to listOf(988.0 to 110, 0.0 to 50, 988.0 to 110, 0.0 to 50, 988.0 to 110, 0.0 to 80),
      // Two falling notes.
      "caution" to listOf(784.0 to 140, 0.0 to 30, 587.0 to 180, 0.0 to 80),
      // One soft note.
      "info" to listOf(659.0 to 160, 0.0 to 80),
    )

    /** 16-bit mono PCM for a tone, with short fades so the beeps do not click; null for an unknown name. */
    fun toneSamples(name: String): ShortArray? {
      val segs = TONES[name] ?: return null
      val total = segs.sumOf { it.second } * SAMPLE_RATE / 1000
      val out = ShortArray(total)
      var i = 0
      for ((hz, ms) in segs) {
        val n = ms * SAMPLE_RATE / 1000
        val fade = min(n / 2, SAMPLE_RATE / 200)  // 5 ms
        for (k in 0 until n) {
          if (i >= total) break
          if (hz > 0) {
            val env = when { k < fade -> k.toDouble() / fade; k > n - fade -> (n - k).toDouble() / fade; else -> 1.0 }
            out[i] = (sin(2 * PI * hz * k / SAMPLE_RATE) * env * 0.6 * Short.MAX_VALUE).toInt().toShort()
          }
          i++
        }
      }
      return out
    }
  }
}
