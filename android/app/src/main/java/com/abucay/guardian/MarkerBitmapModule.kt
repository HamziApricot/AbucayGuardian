package com.abucay.guardian

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.DisplayMetrics
import android.util.LruCache
import android.view.View
import android.view.ViewGroup
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.ReadableType
import com.facebook.react.module.annotations.ReactModule
import java.io.File
import java.io.FileOutputStream
import java.lang.reflect.Proxy
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

@ReactModule(name = MarkerBitmapModule.NAME)
class MarkerBitmapModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    companion object {
        const val NAME = "MarkerBitmap"
        private const val SCALE = 3f
        private const val SPRITE_DENSITY = DisplayMetrics.DENSITY_DEFAULT * 3
        private val renderExecutor = Executors.newFixedThreadPool(3)
        private val avatarMemCache = LruCache<String, Bitmap>(24)
        private val spriteBitmapCache = LruCache<String, Bitmap>(64)
        private val keyLocks = ConcurrentHashMap<String, Any>()
        private val mainHandler = Handler(Looper.getMainLooper())

        private fun lockFor(key: String): Any {
            val existing = keyLocks[key]
            if (existing != null) return existing
            val created = Any()
            return keyLocks.putIfAbsent(key, created) ?: created
        }
    }

    override fun getName(): String = NAME

    @ReactMethod
    fun renderMemberPin(params: ReadableMap, promise: Promise) {
        val memberId = getOptionalString(params, "memberId") ?: "member"
        val avatarUrl = getOptionalString(params, "avatarUrl")
        val initials = getOptionalString(params, "initials")?.take(2)?.ifBlank { "?" } ?: "?"
        val isSelf = getOptionalBoolean(params, "isSelf")
        val isSOS = getOptionalBoolean(params, "isSOS")
        val isSelected = getOptionalBoolean(params, "isSelected")
        val ringColorHex = getOptionalString(params, "ringColor") ?: "#2176AE"
        val statusColorHex = getOptionalString(params, "statusColor") ?: "#22C55E"
        val batteryPct = getOptionalInt(params, "batteryPct", -1)
        val batteryColorHex = getOptionalString(params, "batteryColor") ?: "#16A34A"
        val isCharging = getOptionalBoolean(params, "isCharging")

        renderExecutor.execute {
            try {
                val ctx = reactApplicationContext
                val avatarBitmap = if (!avatarUrl.isNullOrBlank()) loadAvatarBitmap(avatarUrl) else null
                val validAvatar = avatarBitmap?.takeIf { !it.isRecycled && it.width > 0 && it.height > 0 }
                val avatarStateTag = if (validAvatar != null) "img" else "txt"
                val rawKey = "pin_v3|$memberId|${avatarUrl.orEmpty()}|$avatarStateTag|$initials|$isSelf|$isSOS|$isSelected|$ringColorHex|$statusColorHex|$batteryPct|$batteryColorHex|$isCharging"
                val hash = sha256Short(rawKey)
                val iconId = "pin_$hash"

                val pinsDir = File(ctx.cacheDir, "marker_pins").apply { mkdirs() }
                val outFile = File(pinsDir, "$iconId.png")

                val spriteBitmap: Bitmap = synchronized(lockFor(iconId)) {
                    loadSpriteBitmapLocked(iconId, outFile) ?: run {
                        val drawn = drawMemberPinBitmap(
                            avatarBitmap = validAvatar,
                            initials = initials,
                            isSelf = isSelf,
                            isSOS = isSOS,
                            isSelected = isSelected,
                            ringColor = parseColorSafe(ringColorHex, Color.parseColor("#2176AE")),
                            statusColor = parseColorSafe(statusColorHex, Color.parseColor("#22C55E")),
                            batteryPct = batteryPct,
                            batteryColor = parseColorSafe(batteryColorHex, Color.parseColor("#16A34A")),
                            isCharging = isCharging
                        ).apply { density = SPRITE_DENSITY }
                        writeBitmapAtomically(drawn, outFile)
                        spriteBitmapCache.put(iconId, drawn)
                        drawn
                    }
                }

                uploadSpritesToActiveMapViews(mapOf(iconId to spriteBitmap)) { inStyle ->
                    val result = Arguments.createMap().apply {
                        putString("iconId", iconId)
                        putString("uri", Uri.fromFile(outFile).toString())
                        putDouble("scale", SCALE.toDouble())
                        putBoolean("hasAvatar", validAvatar != null)
                        putBoolean("inStyle", inStyle)
                    }
                    promise.resolve(result)
                }
            } catch (t: Throwable) {
                promise.reject("PIN_RENDER_ERROR", t.message ?: "Failed to render pin", t)
            }
        }
    }

    @ReactMethod
    fun renderCompassBeam(colorHex: String, promise: Promise) {
        renderExecutor.execute {
            try {
                val ctx = reactApplicationContext
                val color = parseColorSafe(colorHex, Color.parseColor("#2563EB"))
                val hash = sha256Short("compass_v2|$colorHex")
                val iconId = "compass_$hash"
                val pinsDir = File(ctx.cacheDir, "marker_pins").apply { mkdirs() }
                val outFile = File(pinsDir, "$iconId.png")

                val spriteBitmap: Bitmap = synchronized(lockFor(iconId)) {
                    loadSpriteBitmapLocked(iconId, outFile) ?: run {
                        val drawn = drawCompassBeamBitmap(color).apply { density = SPRITE_DENSITY }
                        writeBitmapAtomically(drawn, outFile)
                        spriteBitmapCache.put(iconId, drawn)
                        drawn
                    }
                }

                uploadSpritesToActiveMapViews(mapOf(iconId to spriteBitmap)) { inStyle ->
                    val result = Arguments.createMap().apply {
                        putString("iconId", iconId)
                        putString("uri", Uri.fromFile(outFile).toString())
                        putDouble("scale", SCALE.toDouble())
                        putBoolean("inStyle", inStyle)
                    }
                    promise.resolve(result)
                }
            } catch (t: Throwable) {
                promise.reject("COMPASS_RENDER_ERROR", t.message ?: "Failed to render compass", t)
            }
        }
    }

    @ReactMethod
    fun syncCachedIcons(iconIds: ReadableArray, promise: Promise) {
        renderExecutor.execute {
            try {
                val pinsDir = File(reactApplicationContext.cacheDir, "marker_pins")
                val sprites = LinkedHashMap<String, Bitmap>()
                for (i in 0 until iconIds.size()) {
                    if (iconIds.getType(i) != ReadableType.String) continue
                    val id = iconIds.getString(i) ?: continue
                    val outFile = File(pinsDir, "$id.png")
                    val bmp = synchronized(lockFor(id)) {
                        loadSpriteBitmapLocked(id, outFile)
                    }
                    if (bmp != null && !bmp.isRecycled && bmp.width > 0 && bmp.height > 0) {
                        sprites[id] = bmp
                    }
                }
                if (sprites.isEmpty()) {
                    promise.resolve(0)
                    return@execute
                }
                uploadSpritesToActiveMapViews(sprites) { ok ->
                    promise.resolve(if (ok) sprites.size else 0)
                }
            } catch (_: Throwable) {
                promise.resolve(0)
            }
        }
    }

    private fun loadSpriteBitmapLocked(iconId: String, outFile: File): Bitmap? {
        spriteBitmapCache.get(iconId)?.let { cached ->
            if (!cached.isRecycled && cached.width > 0 && cached.height > 0) {
                return cached
            }
        }
        if (!outFile.exists() || outFile.length() == 0L) return null
        val opts = BitmapFactory.Options().apply {
            inScaled = false
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val decoded = BitmapFactory.decodeFile(outFile.absolutePath, opts) ?: return null
        if (decoded.width <= 0 || decoded.height <= 0) {
            decoded.recycle()
            return null
        }
        decoded.density = SPRITE_DENSITY
        spriteBitmapCache.put(iconId, decoded)
        return decoded
    }

    /**
     * Registers rendered ARGB_8888 bitmaps directly into any active MapLibre MapView Style,
     * completely bypassing MapLibre's DownloadMapImageTask (Fresco/AsyncTask) pipeline.
     */
    private fun uploadSpritesToActiveMapViews(
        sprites: Map<String, Bitmap>,
        onComplete: (Boolean) -> Unit
    ) {
        mainHandler.post {
            try {
                val activity = reactApplicationContext.currentActivity
                val root = activity?.window?.decorView
                if (root == null) {
                    onComplete(false)
                    return@post
                }

                val mapViewClass = Class.forName("org.maplibre.android.maps.MapView")
                val callbackClass = Class.forName("org.maplibre.android.maps.OnMapReadyCallback")
                val mapViews = ArrayList<View>()
                collectMapViews(root, mapViewClass, mapViews)

                if (mapViews.isEmpty()) {
                    onComplete(false)
                    return@post
                }

                val getMapAsyncMethod = mapViewClass.getMethod("getMapAsync", callbackClass)
                val remaining = AtomicInteger(mapViews.size)
                var uploadedAny = false

                for (mapView in mapViews) {
                    val callback = Proxy.newProxyInstance(
                        callbackClass.classLoader,
                        arrayOf(callbackClass)
                    ) { _, method, args ->
                        if (method.name == "onMapReady") {
                            val map = args?.firstOrNull()
                            if (map != null && addImagesToMapIfStyleReady(map, sprites)) {
                                uploadedAny = true
                            }
                            if (remaining.decrementAndGet() == 0) {
                                onComplete(uploadedAny)
                            }
                        }
                        null
                    }
                    getMapAsyncMethod.invoke(mapView, callback)
                }
            } catch (_: Throwable) {
                onComplete(false)
            }
        }
    }

    private fun collectMapViews(view: View, mapViewClass: Class<*>, out: MutableList<View>) {
        if (mapViewClass.isInstance(view)) {
            out.add(view)
            return
        }
        if (view is ViewGroup) {
            for (i in 0 until view.childCount) {
                collectMapViews(view.getChildAt(i), mapViewClass, out)
            }
        }
    }

    private fun addImagesToMapIfStyleReady(map: Any, sprites: Map<String, Bitmap>): Boolean {
        return try {
            val getStyleMethod = map.javaClass.getMethod("getStyle")
            val style = getStyleMethod.invoke(map) ?: return false
            val isFullyLoaded = try {
                style.javaClass.getMethod("isFullyLoaded").invoke(style) as? Boolean ?: true
            } catch (_: Throwable) {
                true
            }
            if (!isFullyLoaded) return false

            val getImageMethod = style.javaClass.getMethod("getImage", String::class.java)
            val addImageMethod = style.javaClass.getMethod("addImage", String::class.java, Bitmap::class.java)

            for ((iconId, srcBitmap) in sprites) {
                if (srcBitmap.isRecycled || srcBitmap.width <= 0 || srcBitmap.height <= 0) continue
                if (getImageMethod.invoke(style, iconId) != null) continue
                val copy = srcBitmap.copy(Bitmap.Config.ARGB_8888, false)
                copy.density = SPRITE_DENSITY
                addImageMethod.invoke(style, iconId, copy)
            }
            true
        } catch (_: Throwable) {
            false
        }
    }

    private fun replaceFileAtomically(tempFile: File, targetFile: File) {
        if (targetFile.exists()) {
            targetFile.delete()
        }
        if (!tempFile.renameTo(targetFile)) {
            tempFile.copyTo(targetFile, overwrite = true)
            tempFile.delete()
        }
    }

    private fun writeBitmapAtomically(bitmap: Bitmap, outFile: File) {
        val parent = outFile.parentFile ?: return
        parent.mkdirs()
        val tmpFile = File.createTempFile("${outFile.nameWithoutExtension}_", ".tmp", parent)
        try {
            FileOutputStream(tmpFile).use { fos ->
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, fos)
                fos.flush()
            }
            replaceFileAtomically(tmpFile, outFile)
        } catch (t: Throwable) {
            tmpFile.delete()
            throw t
        }
    }

    private fun drawMemberPinBitmap(
        avatarBitmap: Bitmap?,
        initials: String,
        isSelf: Boolean,
        isSOS: Boolean,
        isSelected: Boolean,
        ringColor: Int,
        statusColor: Int,
        batteryPct: Int,
        batteryColor: Int,
        isCharging: Boolean
    ): Bitmap {
        val s = SCALE
        val hasBattery = batteryPct >= 0
        val widthDp = 82f
        val heightDp = if (hasBattery) 91f else 77f
        val w = (widthDp * s).toInt()
        val h = (heightDp * s).toInt()
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)

        val cx = w / 2f
        val cy = 37f * s
        val bezelRadius = 28f * s
        val pillTop = cy + bezelRadius - 4f * s
        val pillH = 17f * s
        val pointerTopY = if (hasBattery) pillTop + pillH - 1.5f * s else cy + bezelRadius - 2f * s
        val tipBottomY = pointerTopY + 11f * s

        val paint = Paint(Paint.ANTI_ALIAS_FLAG)

        if (isSOS) {
            paint.style = Paint.Style.FILL
            paint.color = Color.argb(64, 220, 38, 38)
            canvas.drawCircle(cx, cy, 34f * s, paint)
        } else if (isSelected) {
            paint.style = Paint.Style.FILL
            paint.color = withAlpha(ringColor, 36)
            canvas.drawCircle(cx, cy, 33.5f * s, paint)
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = 1.5f * s
            paint.color = withAlpha(ringColor, 120)
            canvas.drawCircle(cx, cy, 33.5f * s, paint)
        }

        paint.style = Paint.Style.FILL
        paint.color = Color.argb(60, 15, 23, 42)
        canvas.drawOval(
            RectF(cx - 4.5f * s, tipBottomY - 1.3f * s, cx + 4.5f * s, tipBottomY + 1.8f * s),
            paint
        )

        paint.color = Color.argb(46, 15, 23, 42)
        canvas.drawCircle(cx, cy + 2.5f * s, bezelRadius + 1f * s, paint)

        paint.style = Paint.Style.FILL
        paint.color = if (isSOS) Color.parseColor("#FEF2F2") else Color.WHITE
        canvas.drawCircle(cx, cy, bezelRadius, paint)

        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 3f * s
        paint.color = ringColor
        canvas.drawCircle(cx, cy, 23.5f * s, paint)

        paint.style = Paint.Style.FILL
        paint.color = Color.WHITE
        canvas.drawCircle(cx, cy, 21.5f * s, paint)

        val photoRadius = 20f * s
        if (avatarBitmap != null && !avatarBitmap.isRecycled && avatarBitmap.width > 0 && avatarBitmap.height > 0) {
            val shader = BitmapShader(avatarBitmap, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
            val matrix = Matrix()
            val diameter = photoRadius * 2f
            val scaleFactor = maxOf(
                diameter / avatarBitmap.width.toFloat(),
                diameter / avatarBitmap.height.toFloat()
            )
            val dx = (cx - photoRadius) + (diameter - avatarBitmap.width * scaleFactor) / 2f
            val dy = (cy - photoRadius) + (diameter - avatarBitmap.height * scaleFactor) / 2f
            matrix.setScale(scaleFactor, scaleFactor)
            matrix.postTranslate(dx, dy)
            shader.setLocalMatrix(matrix)

            val photoPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                this.shader = shader
                isFilterBitmap = true
            }
            canvas.drawCircle(cx, cy, photoRadius, photoPaint)
        } else {
            paint.style = Paint.Style.FILL
            paint.color = ringColor
            canvas.drawCircle(cx, cy, photoRadius, paint)

            if (isSelf) {
                val arrow = Path().apply {
                    moveTo(cx + 6f * s, cy - 7f * s)
                    lineTo(cx - 7f * s, cy - 1f * s)
                    lineTo(cx - 1f * s, cy + 1f * s)
                    lineTo(cx + 1f * s, cy + 7f * s)
                    close()
                }
                paint.color = Color.WHITE
                canvas.drawPath(arrow, paint)
            } else {
                val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    color = Color.WHITE
                    textSize = 15.5f * s
                    typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
                    textAlign = Paint.Align.CENTER
                }
                val baseline = cy - (textPaint.descent() + textPaint.ascent()) / 2f
                canvas.drawText(initials, cx, baseline, textPaint)
            }
        }

        val badgeCx = cx + 19.5f * s
        val badgeCy = cy - 19.5f * s
        if (isSOS) {
            val r = 9.5f * s
            paint.style = Paint.Style.FILL
            paint.color = Color.parseColor("#DC2626")
            canvas.drawCircle(badgeCx, badgeCy, r, paint)
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = 2f * s
            paint.color = Color.WHITE
            canvas.drawCircle(badgeCx, badgeCy, r, paint)

            val exPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.WHITE
                textSize = 11f * s
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
                textAlign = Paint.Align.CENTER
            }
            val exBase = badgeCy - (exPaint.descent() + exPaint.ascent()) / 2f
            canvas.drawText("!", badgeCx, exBase, exPaint)
        } else {
            val r = 6.5f * s
            paint.style = Paint.Style.FILL
            paint.color = statusColor
            canvas.drawCircle(badgeCx, badgeCy, r, paint)
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = 2.3f * s
            paint.color = Color.WHITE
            canvas.drawCircle(badgeCx, badgeCy, r, paint)
        }

        if (hasBattery) {
            val pillLabel = if (isCharging) "⚡$batteryPct%" else "$batteryPct%"
            val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.WHITE
                textSize = 9.2f * s
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
                textAlign = Paint.Align.CENTER
            }
            val textW = labelPaint.measureText(pillLabel)
            val pillW = maxOf(34f * s, textW + 13f * s)
            val pillRect = RectF(cx - pillW / 2f, pillTop, cx + pillW / 2f, pillTop + pillH)

            drawTeardropTip(canvas, cx, pointerTopY, tipBottomY, ringColor, s)

            paint.style = Paint.Style.FILL
            paint.color = batteryColor
            canvas.drawRoundRect(pillRect, 8.5f * s, 8.5f * s, paint)

            paint.style = Paint.Style.STROKE
            paint.strokeWidth = 1.6f * s
            paint.color = Color.WHITE
            canvas.drawRoundRect(pillRect, 8.5f * s, 8.5f * s, paint)

            val pillBase = pillTop + pillH / 2f - (labelPaint.descent() + labelPaint.ascent()) / 2f
            canvas.drawText(pillLabel, cx, pillBase, labelPaint)
        } else {
            drawTeardropTip(canvas, cx, pointerTopY, tipBottomY, ringColor, s)
        }

        return bitmap
    }

    private fun drawTeardropTip(
        canvas: Canvas,
        cx: Float,
        topY: Float,
        bottomY: Float,
        fillColor: Int,
        s: Float
    ) {
        val halfW = 6.8f * s
        val tipPath = Path().apply {
            moveTo(cx - halfW, topY)
            lineTo(cx + halfW, topY)
            quadTo(cx + 2.2f * s, (topY + bottomY) * 0.52f, cx, bottomY)
            quadTo(cx - 2.2f * s, (topY + bottomY) * 0.52f, cx - halfW, topY)
            close()
        }
        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = fillColor
        }
        val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 1.8f * s
            strokeJoin = Paint.Join.ROUND
            color = Color.WHITE
        }
        canvas.drawPath(tipPath, fillPaint)
        canvas.drawPath(tipPath, strokePaint)
    }

    private fun drawCompassBeamBitmap(beamColor: Int): Bitmap {
        val s = SCALE
        val sizeDp = 136f
        val size = (sizeDp * s).toInt()
        val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val cx = size / 2f
        val cy = size / 2f

        val outerR = 64f * s
        val innerR = 14f * s
        val outerGrad = RadialGradient(
            cx, cy, outerR,
            intArrayOf(
                withAlpha(beamColor, 130),
                withAlpha(beamColor, 52),
                withAlpha(beamColor, 0)
            ),
            floatArrayOf(0.18f, 0.65f, 1f),
            Shader.TileMode.CLAMP
        )
        val outerRect = RectF(cx - outerR, cy - outerR, cx + outerR, cy + outerR)
        val innerRect = RectF(cx - innerR, cy - innerR, cx + innerR, cy + innerR)
        val outerCone = Path().apply {
            arcTo(outerRect, 234f, 72f, true)
            arcTo(innerRect, 306f, -72f, false)
            close()
        }
        val conePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            shader = outerGrad
        }
        canvas.drawPath(outerCone, conePaint)

        val coreR = 58f * s
        val coreGrad = RadialGradient(
            cx, cy, coreR,
            intArrayOf(
                withAlpha(beamColor, 145),
                withAlpha(beamColor, 44),
                withAlpha(beamColor, 0)
            ),
            floatArrayOf(0.22f, 0.72f, 1f),
            Shader.TileMode.CLAMP
        )
        val coreRect = RectF(cx - coreR, cy - coreR, cx + coreR, cy + coreR)
        val coreCone = Path().apply {
            arcTo(coreRect, 254f, 32f, true)
            arcTo(innerRect, 286f, -32f, false)
            close()
        }
        conePaint.shader = coreGrad
        canvas.drawPath(coreCone, conePaint)

        val dartShadow = Path().apply {
            moveTo(cx, cy - 46f * s)
            lineTo(cx + 8.5f * s, cy - 32f * s)
            lineTo(cx, cy - 35.5f * s)
            lineTo(cx - 8.5f * s, cy - 32f * s)
            close()
        }
        val shadowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.argb(64, 15, 23, 42)
        }
        canvas.drawPath(dartShadow, shadowPaint)

        val dartPath = Path().apply {
            moveTo(cx, cy - 47.5f * s)
            lineTo(cx + 8.5f * s, cy - 33.5f * s)
            lineTo(cx, cy - 37f * s)
            lineTo(cx - 8.5f * s, cy - 33.5f * s)
            close()
        }
        val dartFill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = beamColor
        }
        val dartStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 2.2f * s
            strokeJoin = Paint.Join.ROUND
            color = Color.WHITE
        }
        canvas.drawPath(dartPath, dartFill)
        canvas.drawPath(dartPath, dartStroke)

        return bitmap
    }

    private fun loadAvatarBitmap(urlStr: String): Bitmap? {
        val trimmed = urlStr.trim()
        if (trimmed.isEmpty()) return null

        avatarMemCache.get(trimmed)?.let { cached ->
            if (!cached.isRecycled && cached.width > 0 && cached.height > 0) return cached
        }

        return try {
            val decoded = when {
                trimmed.startsWith("data:", ignoreCase = true) -> decodeDataUri(trimmed)
                trimmed.startsWith("file://", ignoreCase = true) -> {
                    val path = Uri.parse(trimmed).path ?: return null
                    decodeFileDownsampled(File(path))
                }
                trimmed.startsWith("content://", ignoreCase = true) -> {
                    val bytes = reactApplicationContext.contentResolver
                        .openInputStream(Uri.parse(trimmed))
                        ?.use { it.readBytes() } ?: return null
                    decodeBytesDownsampled(bytes)
                }
                trimmed.startsWith("http://", ignoreCase = true) ||
                    trimmed.startsWith("https://", ignoreCase = true) -> {
                    val key = "avatar_${sha256Short(trimmed)}"
                    val cacheDir = File(reactApplicationContext.cacheDir, "avatar_cache").apply { mkdirs() }
                    val cachedFile = File(cacheDir, "$key.img")

                    synchronized(lockFor(key)) {
                        if (!cachedFile.exists() || cachedFile.length() == 0L) {
                            downloadUrlToFile(trimmed, cachedFile)
                        }
                    }
                    if (!cachedFile.exists() || cachedFile.length() == 0L) return null
                    decodeFileDownsampled(cachedFile)
                }
                else -> null
            }

            if (decoded != null && decoded.width > 0 && decoded.height > 0) {
                avatarMemCache.put(trimmed, decoded)
                decoded
            } else {
                decoded?.recycle()
                null
            }
        } catch (_: Throwable) {
            null
        }
    }

    private fun decodeDataUri(dataUri: String): Bitmap? {
        val commaIdx = dataUri.indexOf(',')
        if (commaIdx <= 0 || commaIdx >= dataUri.length - 1) return null
        val bytes = Base64.decode(dataUri.substring(commaIdx + 1), Base64.DEFAULT)
        return decodeBytesDownsampled(bytes)
    }

    private fun computeInSampleSize(bounds: BitmapFactory.Options): Int? {
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        val maxDim = maxOf(bounds.outWidth, bounds.outHeight)
        var sampleSize = 1
        while (maxDim / sampleSize > 256) {
            sampleSize *= 2
        }
        return sampleSize
    }

    private fun decodeFileDownsampled(file: File): Bitmap? {
        if (!file.exists() || file.length() == 0L) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.absolutePath, bounds)
        val sampleSize = computeInSampleSize(bounds) ?: return null
        return BitmapFactory.decodeFile(
            file.absolutePath,
            BitmapFactory.Options().apply { inSampleSize = sampleSize }
        )
    }

    private fun decodeBytesDownsampled(bytes: ByteArray): Bitmap? {
        if (bytes.isEmpty()) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val sampleSize = computeInSampleSize(bounds) ?: return null
        return BitmapFactory.decodeByteArray(
            bytes,
            0,
            bytes.size,
            BitmapFactory.Options().apply { inSampleSize = sampleSize }
        )
    }

    private fun downloadUrlToFile(initialUrl: String, targetFile: File) {
        var currentUrl = initialUrl
        var hops = 0
        while (hops < 5) {
            val connection = URL(currentUrl).openConnection()
            if (connection !is HttpURLConnection) return
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 8_000
            connection.readTimeout = 10_000
            connection.setRequestProperty("User-Agent", "AbucayGuardian-MarkerLoader")
            try {
                connection.connect()
                val code = connection.responseCode
                if (code in 301..303 || code == 307 || code == 308) {
                    val loc = connection.getHeaderField("Location") ?: return
                    currentUrl = URL(URL(currentUrl), loc).toString()
                    hops++
                    continue
                }
                if (code !in 200..299) return
                val parent = targetFile.parentFile ?: return
                parent.mkdirs()
                val temp = File.createTempFile("${targetFile.nameWithoutExtension}_", ".part", parent)
                try {
                    connection.inputStream.use { input ->
                        FileOutputStream(temp).use { output ->
                            input.copyTo(output)
                            output.flush()
                        }
                    }
                    if (temp.length() > 0L) {
                        replaceFileAtomically(temp, targetFile)
                    } else {
                        temp.delete()
                    }
                } catch (t: Throwable) {
                    temp.delete()
                    throw t
                }
                return
            } finally {
                connection.disconnect()
            }
        }
    }

    private fun getOptionalString(map: ReadableMap, key: String): String? =
        if (map.hasKey(key) && !map.isNull(key) && map.getType(key) == ReadableType.String) {
            map.getString(key)
        } else null

    private fun getOptionalBoolean(map: ReadableMap, key: String): Boolean =
        if (map.hasKey(key) && !map.isNull(key) && map.getType(key) == ReadableType.Boolean) {
            map.getBoolean(key)
        } else false

    private fun getOptionalInt(map: ReadableMap, key: String, fallback: Int): Int {
        if (!map.hasKey(key) || map.isNull(key)) return fallback
        return if (map.getType(key) == ReadableType.Number) {
            val d = map.getDouble(key)
            if (d.isFinite()) d.toInt() else fallback
        } else fallback
    }

    private fun parseColorSafe(hex: String, fallback: Int): Int =
        try {
            Color.parseColor(hex)
        } catch (_: Throwable) {
            fallback
        }

    private fun withAlpha(color: Int, alpha: Int): Int =
        Color.argb(alpha, Color.red(color), Color.green(color), Color.blue(color))

    private fun sha256Short(input: String): String {
        val bytes = MessageDigest.getInstance("SHA-256").digest(input.toByteArray())
        return bytes.take(10).joinToString("") { "%02x".format(it) }
    }
}
