package app.rescore.domain

import java.math.BigDecimal
import java.math.RoundingMode

/*
 * Number formatting as JavaScript does it, so text the ranker writes reads
 * the same on both apps and the parity fixture compares exactly.
 */

/** Number.prototype.toFixed: the exact binary value, halves away from zero. */
fun jsFixed(value: Double, digits: Int): String =
    BigDecimal(value).setScale(digits, RoundingMode.HALF_UP).toPlainString()

/** String(number) for the short values the ranker prints. */
fun jsNumber(value: Double): String =
    if (value == Math.floor(value) && Math.abs(value) < 1e15) value.toLong().toString()
    else value.toString()

/** Math.round: halves toward positive infinity. */
fun jsRound(value: Double): Double = Math.floor(value + 0.5).let { floor ->
    // floor(x + 0.5) overshoots only for the largest double below 0.5.
    if (floor - value > 0.5) floor - 1 else floor
}

fun round1(value: Double): Double = jsRound(value * 10) / 10

fun round2(value: Double): Double = jsRound(value * 100) / 100
