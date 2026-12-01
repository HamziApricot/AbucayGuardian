package com.abucay.guardian

import android.content.Context
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Build
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import kotlin.math.PI
import kotlin.math.roundToInt
import kotlin.math.sin

class SurvivalToolsModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private var savedMusicVolume: Int? = null
    private var whistleThread: Thread? = null
    @Volatile
    private var whistleRunning: Boolean = false
    private var activeTrack: AudioTrack? = null

    override fun getName(): String = "SurvivalToolsModule"

    private fun findRearFlashCameraId(cameraManager: CameraManager): String? {
        return try {
            for (id in cameraManager.cameraIdList) {
                val chars = cameraManager.getCameraCharacteristics(id)
                val hasFlash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
                val facing = chars.get(CameraCharacteristics.LENS_FACING)
                if (hasFlash && facing == CameraCharacteristics.LENS_FACING_BACK) {
                    return id
                }
            }
            for (id in cameraManager.cameraIdList) {
                val chars = cameraManager.getCameraCharacteristics(id)
                if (chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true) {
                    return id
                }
            }
            null
        } catch (_: Throwable) {
            null
        }
    }

    @ReactMethod
    fun hasFlash(promise: Promise) {
        try {
            val cm = reactApplicationContext.getSystemService(Context.CAMERA_SERVICE) as? CameraManager
            promise.resolve(cm != null && findRearFlashCameraId(cm) != null)
        } catch (_: Throwable) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun setTorch(enabled: Boolean, promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
                promise.resolve(false)
                return
            }
            val cm = reactApplicationContext.getSystemService(Context.CAMERA_SERVICE) as? CameraManager
            val cameraId = cm?.let { findRearFlashCameraId(it) }
            if (cm == null || cameraId == null) {
                promise.resolve(false)
                return
            }
            cm.setTorchMode(cameraId, enabled)
            promise.resolve(true)
        } catch (_: Throwable) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun boostMediaVolume(promise: Promise) {
        try {
            boostVolumeInternal()
            promise.resolve(true)
        } catch (_: Throwable) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun restoreMediaVolume(promise: Promise) {
        try {
            restoreVolumeInternal()
            promise.resolve(true)
        } catch (_: Throwable) {
            promise.resolve(false)
        }
    }

    private fun boostVolumeInternal() {
        val am = reactApplicationContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
        if (savedMusicVolume == null) {
            savedMusicVolume = am.getStreamVolume(AudioManager.STREAM_MUSIC)
        }
        val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        am.setStreamVolume(AudioManager.STREAM_MUSIC, maxVol, 0)
    }

    private fun restoreVolumeInternal() {
        val prev = savedMusicVolume
        savedMusicVolume = null
        if (prev != null) {
            val am = reactApplicationContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            am?.setStreamVolume(AudioManager.STREAM_MUSIC, prev, 0)
        }
    }

    private fun stopWhistleInternal() {
        whistleRunning = false
        try {
            activeTrack?.pause()
            activeTrack?.flush()
            activeTrack?.release()
        } catch (_: Throwable) {
        } finally {
            activeTrack = null
        }
        try {
            whistleThread?.join(250)
        } catch (_: Throwable) {
        } finally {
            whistleThread = null
        }
    }

    @ReactMethod
    fun startWhistle(freqHz: Double, dualFreqHz: Double, promise: Promise) {
        try {
            stopWhistleInternal()
            boostVolumeInternal()

            val sampleRate = 22050
            val numSamples = sampleRate // 1.0s buffer; integer Hz guarantees seamless loop
            val pcm = ShortArray(numSamples)
            val f1 = freqHz.roundToInt().coerceIn(2000, 6000)
            val f2 = if (dualFreqHz > 0) dualFreqHz.roundToInt().coerceIn(2000, 6000) else 0

            for (i in 0 until numSamples) {
                val t = i.toDouble() / sampleRate
                var sample = sin(2.0 * PI * f1 * t)
                if (f2 > 0) {
                    val mod = 0.5 + 0.5 * sin(2.0 * PI * 6.0 * t)
                    sample = sample * (1.0 - mod * 0.5) + sin(2.0 * PI * f2 * t) * (mod * 0.5)
                }
                pcm[i] = (sample * 32000.0).roundToInt().coerceIn(-32767, 32767).toShort()
            }

            val minBuf = AudioTrack.getMinBufferSize(
                sampleRate,
                AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            )
            val bufferBytes = maxOf(minBuf, numSamples * 2)

            val track = AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(sampleRate)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build()
                )
                .setTransferMode(AudioTrack.MODE_STREAM)
                .setBufferSizeInBytes(bufferBytes)
                .build()

            activeTrack = track
            whistleRunning = true
            track.setVolume(1.0f)
            track.play()

            val thread = Thread {
                try {
                    while (whistleRunning) {
                        val written = track.write(pcm, 0, pcm.size)
                        if (written < 0) break
                    }
                } catch (_: Throwable) {
                }
            }
            thread.isDaemon = true
            whistleThread = thread
            thread.start()

            promise.resolve(true)
        } catch (t: Throwable) {
            stopWhistleInternal()
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun stopWhistle(promise: Promise) {
        try {
            stopWhistleInternal()
            restoreVolumeInternal()
            promise.resolve(true)
        } catch (_: Throwable) {
            promise.resolve(false)
        }
    }

    override fun invalidate() {
        stopWhistleInternal()
        restoreVolumeInternal()
        super.invalidate()
    }
}
