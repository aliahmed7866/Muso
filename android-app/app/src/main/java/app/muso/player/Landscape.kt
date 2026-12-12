package app.muso.player

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.Shader
import java.util.Random
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

/** Small, static screen prints. Keep the sun and the ridges inside the horizontal
 * centre crop, with the main subject to the right of Android's track labels. */
internal object Landscape {
    const val SIZE = 400
    // Zenith, middle sky, horizon, sun, far hills, near hills, shadow.
    private val palettes = arrayOf(
        "25144C 9855A9 FF845D FFEBA9 C45574 612A63 211634",
        "061E42 085178 18C5B4 FFE4AE 388CA5 10516A 061932",
        "1D193D 664BBB F08DCD FFE5CB A864C5 4A3588 151339",
        "151E40 3C65BD FF9873 FFF1B9 C46283 384688 0B1937",
        "0C2633 09605F 93D987 FFF6BB 3C9986 12615C 0B2633",
        "3A1136 B32F64 FF8C4D FFE39A E45150 80254D 290F31",
        "091134 293E99 54BEDD DDFEFF 337EC2 203886 0C183E",
        "2A1941 935179 F4AF70 FFF3CB C97965 653F60 271933"
    ).map { palette -> palette.split(' ').map { Color.parseColor("#$it") }.toIntArray() }

    fun draw(seed: Int): Bitmap {
        val bitmap = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888)
        Print(Canvas(bitmap), palettes[seed and 7], seed).paintScene()
        return bitmap
    }

    private class Print(val canvas: Canvas, val ink: IntArray, seed: Int) {
        private val random = Random(seed.toLong() * 2654435761L)
        private fun range(a: Float, b: Float) = a + random.nextFloat() * (b - a)
        private val p = Paint(Paint.ANTI_ALIAS_FLAG)
        private val path = Path()
        private val style = random.nextInt(3)
        private val x = range(239f, 294f)
        private val y = range(153f, 181f)
        private val radius = range(51f, 74f)

        private fun color(c: Int, alpha: Int = 255, width: Float = 0f): Paint {
            p.shader = null
            p.color = c
            p.alpha = alpha
            p.style = if (width > 0f) Paint.Style.STROKE else Paint.Style.FILL
            p.strokeWidth = width
            return p
        }

        private fun gradient(top: Float, bottom: Float, vararg colors: Int): Paint {
            color(Color.WHITE)
            p.shader = LinearGradient(0f, top, 0f, bottom, colors, null, Shader.TileMode.CLAMP)
            return p
        }

        fun paintScene() {
            canvas.drawRect(0f, 0f, 400f, 400f, gradient(-15f, 232f, ink[0], ink[1], ink[2]))
            p.shader = RadialGradient(x, y, radius * 2.75f, ink[3], ink[3] and 0xffffff, Shader.TileMode.CLAMP)
            p.alpha = 116
            canvas.drawRect(0f, 0f, 400f, 400f, p)
            repeat(92) {
                val sx = range(0f, 400f)
                val sy = range(0f, 150f)
                canvas.drawCircle(sx, sy, range(.26f, 1.15f), color(ink[3], random.nextInt(158) + 68))
                if (it < 6) {
                    val r = range(2.4f, 5.2f)
                    canvas.drawLine(sx, sy - r, sx, sy + r, color(ink[3], 200, .9f))
                    canvas.drawLine(sx - r * .65f, sy, sx + r * .65f, sy, p)
                }
            }
            canvas.drawCircle(x, y, radius + 11f, color(ink[3], 125, .85f))
            canvas.drawCircle(x, y, radius + 16f, color(ink[3], 75, .65f))
            canvas.drawCircle(x, y, radius, gradient(y - radius, y + radius, ink[3], ink[3], ink[2]))
            if (style == 1) {
                canvas.save()
                canvas.rotate(-22f, x, y)
                canvas.drawArc(x - 125f, y - 19f, x + 125f, y + 19f, -53f, 286f, false, color(ink[3], 225, 1.7f))
                canvas.drawCircle(x - 123f, y + 3f, 3.4f, color(ink[3]))
                canvas.restore()
            } else {
                val bx = range(62f, 138f)
                repeat(5) {
                    val cx = bx + it * 17f
                    val cy = range(92f, 109f) + abs(it - 2) * 5f
                    val span = range(3f, 7f)
                    path.reset()
                    path.moveTo(cx - span, cy - 2f)
                    path.quadTo(cx - span * .5f, cy - 3f, cx, cy)
                    path.quadTo(cx + span * .4f, cy - 4f, cx + span, cy - 4f)
                    canvas.drawPath(path, color(ink[6], 220, 1.55f))
                }
            }
            repeat(20) {
                val sx = range(-30f, 370f)
                val sy = range(137f, 208f)
                canvas.drawOval(sx, sy, sx + range(17f, 124f), sy + range(.5f, 2.6f), color(ink[2], random.nextInt(74) + 38))
            }
            ridge(205f, 47f, ink[4], ink[2])
            ridge(224f, 33f, ink[5], ink[4])
            if (style == 1) {
                ridge(272f, 68f, ink[4], ink[5], contours = true)
                ridge(317f, 78f, ink[5], ink[6], contours = true)
                ridge(365f, 68f, ink[6], ink[6], contours = true)
            } else {
                water()
                shore(false)
                shore(true)
            }
        }

        private fun ridge(base: Float, height: Float, light: Int, dark: Int, contours: Boolean = false) {
            val a = range(0f, 6.28f)
            val b = range(.7f, 1.4f)
            path.reset()
            for (i in 0..400 step 2) {
                val t = i * .019f * b
                val rough = if (style == 1) 0f else .09f * sin(5f * t + a) + range(-.024f, .024f)
                val py = base + height * (.59f * sin(t + a) + .27f * cos(2.3f * t) + rough) -
                    (if (i < 155) (155 - i) * .19f else 0f)
                if (i == 0) path.moveTo(0f, py) else path.lineTo(i.toFloat(), py)
            }
            path.lineTo(401f, 430f)
            path.lineTo(-1f, 430f)
            path.close()
            canvas.drawPath(path, gradient(base - height * .75f, base + height * 1.16f, light, dark))
            canvas.save()
            repeat(if (contours) 13 else 1) {
                canvas.drawPath(path, color(ink[3], if (it == 0) 112 else 55, if (it == 0) 1.5f else .85f))
                canvas.translate(0f, 3f + it * .46f)
            }
            canvas.restore()
        }

        private fun water() {
            canvas.drawRect(0f, 244f, 400f, 400f, gradient(244f, 389f, ink[2], ink[5], ink[6]))
            repeat(210) {
                val py = range(244f, 388f)
                val sx = range(0f, 400f)
                canvas.drawLine(sx, py, sx + range(4f, 43f), py, color(ink[6], random.nextInt(80) + 15, range(.55f, 1.9f)))
            }
            repeat(130) {
                val t = random.nextFloat()
                val py = 245f + t * 124f
                val sx = x + range(-1f, 1f) * (8f + 56f * t)
                val size = range(1f, 5f + 23f * (1f - t))
                canvas.drawLine(sx - size, py, sx + size, py, color(ink[3], (235f - 172f * t).toInt(), range(.65f, 2.4f)))
            }
        }

        private fun shore(right: Boolean) {
            canvas.save()
            if (right) {
                canvas.translate(400f, 0f)
                canvas.scale(-1f, 1f)
            }
            val edge = if (right) range(80f, 156f) else range(169f, 292f)
            val start = if (right) range(258f, 293f) else range(208f, 256f)
            val end = if (right) 354f else 390f
            path.reset()
            path.moveTo(0f, start)
            for (i in 0..edge.toInt() step 3) {
                val xx = i.toFloat()
                val yy = start + (end - start) * xx / edge + 8f * sin(xx * .057f) + range(-2f, 2f)
                path.lineTo(xx, yy)
                if (style == 2 && i % 6 == 0) {
                    val h = range(35f, 136f) * (1f - xx / edge)
                    for (j in 1..5) {
                        val half = h * (.06f + .019f * j)
                        val py = yy - h + h * .17f * j
                        canvas.drawLine(xx, py - h * .17f, xx - half, py + h * .18f, color(ink[6], 255, half * .8f))
                        canvas.drawLine(xx, py - h * .17f, xx + half, py + h * .18f, p)
                    }
                }
            }
            path.lineTo(400f, 418f)
            path.lineTo(0f, 418f)
            path.close()
            canvas.drawPath(path, color(ink[6]))
            canvas.restore()
        }
    }
}
