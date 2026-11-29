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
  private var ttsFailed = false
  private val waitingForInit = mutableListOf<() -> Unit>()
  private var focusRequest: AudioFocusRequest? = null
  private var track: AudioTrack? = null
  private var current: Promise? = null
  private var utteranceSeq = 0
  private var selectedVoice: String? = null

  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("no React context")

  private val attributes: AudioAttributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
    .build()

  override fun definition() = ModuleDefinition {
    Name("OpenVfrVoice")

    // Plays `tone` ("urgent" | "caution" | "info" | "none"), then speaks `text` (may be empty). Resolves when done, also when the
    // engine is missing (then only the tone plays) or the item was stopped. `urgent` raises the pitch a little.
    AsyncFunction("speak") { text: String, tone: String, urgent: Boolean, voiceId: String?, promise: Promise ->
      main.post { startItem(text, tone, urgent, voiceId, promise) }
    }

    // Stops what is playing (its promise resolves) and releases the audio focus.
    Function("stop") {
      main.post { finish() }
    }

    // English voices that work offline: [{ id, name, language, quality: "high" | "normal", network: false }].
    AsyncFunction("voices") { promise: Promise ->
      main.post {
        withEngine { engine ->
          promise.resolve(if (engine == null) emptyList<Map<String, Any>>() else offlineEnglishVoices(engine).map { v ->
            mapOf(
              "id" to v.name,
              "name" to v.name,
              "language" to v.locale.toLanguageTag(),
              "quality" to if (v.quality >= Voice.QUALITY_HIGH) "high" else "normal",
              "network" to false,
            )
          })
        }
      }
    }

    // Whether an offline English voice is available (otherwise only the tones play).
    AsyncFunction("isAvailable") { promise: Promise ->
      main.post { withEngine { engine -> promise.resolve(engine != null && offlineEnglishVoices(engine).isNotEmpty()) } }
    }

    OnDestroy {
      main.post {
        finish()
        tts?.shutdown()
        tts = null
        ttsReady = false
      }
    }
  }

  // ── Engine ──────────────────────────────────────────────────────────────

  /** Runs `block` with a ready engine, or null when there is none. Main thread. */
  private fun withEngine(block: (TextToSpeech?) -> Unit) {
    if (ttsReady) return block(tts)
    if (ttsFailed) return block(null)
    waitingForInit.add { block(if (ttsReady) tts else null) }
    if (tts != null) return
    // The Google engine has the best offline voices; fall back to the device default.
    tts = try {
      TextToSpeech(context, { status -> main.post { onInit(status) } }, "com.google.android.tts")
    } catch (e: Exception) {
      try { TextToSpeech(context) { status -> main.post { onInit(status) } } } catch (e2: Exception) { null }
    }
    if (tts == null) onInit(TextToSpeech.ERROR)
  }

  private fun onInit(status: Int) {
    val engine = tts
    if (status == TextToSpeech.SUCCESS && engine != null) {
      engine.setAudioAttributes(attributes)
      engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}
        override fun onDone(utteranceId: String?) { main.post { if (utteranceId == "u$utteranceSeq") finish() } }
        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) { main.post { if (utteranceId == "u$utteranceSeq") finish() } }
        override fun onError(utteranceId: String?, errorCode: Int) { main.post { if (utteranceId == "u$utteranceSeq") finish() } }
        override fun onStop(utteranceId: String?, interrupted: Boolean) { main.post { if (utteranceId == "u$utteranceSeq") finish() } }
      })
      ttsReady = true
      selectedVoice = null
    } else {
      ttsFailed = true
      tts?.shutdown()
      tts = null
    }
    val waiting = waitingForInit.toList()
    waitingForInit.clear()
    waiting.forEach { it() }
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

  private fun startItem(text: String, tone: String, urgent: Boolean, voiceId: String?, promise: Promise) {
    finish()  // one item at a time; the JS queue does not overlap them, this only guards
    current = promise
    requestFocus()
    val pcm = toneSamples(tone)
    if (pcm == null) {
      speakText(text, urgent, voiceId)
      return
    }
    val t = try {
      AudioTrack.Builder()
        .setAudioAttributes(attributes)
        .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(SAMPLE_RATE)
          .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
        .setTransferMode(AudioTrack.MODE_STATIC)
        .setBufferSizeInBytes(pcm.size * 2)
        .build()
    } catch (e: Exception) { null }
    if (t == null) { speakText(text, urgent, voiceId); return }
    t.write(pcm, 0, pcm.size)
    track = t
    t.play()
    val p = promise
    main.postDelayed({
      if (current !== p) return@postDelayed
      releaseTrack()
      speakText(text, urgent, voiceId)
    }, pcm.size * 1000L / SAMPLE_RATE + 60)
  }

  private fun speakText(text: String, urgent: Boolean, voiceId: String?) {
    if (text.isBlank()) { finish(); return }
    val p = current
    withEngine { engine ->
      if (current !== p) return@withEngine
      if (engine == null) { finish(); return@withEngine }
      applyVoice(engine, voiceId)
      engine.setPitch(if (urgent) 1.15f else 1.0f)
      engine.setSpeechRate(1.0f)
      utteranceSeq += 1
      val params = Bundle()
      val r = engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, "u$utteranceSeq")
      if (r != TextToSpeech.SUCCESS) finish()
    }
  }

  private fun finish() {
    releaseTrack()
    tts?.takeIf { ttsReady }?.stop()
    abandonFocus()
    val p = current
    current = null
    p?.resolve(null)
  }

  private fun releaseTrack() {
    track?.let { try { it.stop() } catch (_: Exception) {}; it.release() }
    track = null
  }

  private fun requestFocus() {
    val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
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
    val am = (appContext.reactContext ?: return).getSystemService(Context.AUDIO_SERVICE) as AudioManager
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

    /** (frequency Hz, duration ms) segments; 0 Hz is silence. */
    private val TONES: Map<String, List<Pair<Double, Int>>> = mapOf(
      // Three quick high beeps: hard to miss over engine noise.
      "urgent" to listOf(988.0 to 110, 0.0 to 50, 988.0 to 110, 0.0 to 50, 988.0 to 110, 0.0 to 80),
      // Two falling notes.
      "caution" to listOf(784.0 to 140, 0.0 to 30, 587.0 to 180, 0.0 to 80),
      // One soft note.
      "info" to listOf(659.0 to 160, 0.0 to 80),
    )

    /** 16-bit mono PCM for a tone, with short fades so the beeps do not click; null for "none" or an unknown name. */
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
