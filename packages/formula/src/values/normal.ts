// The standard normal distribution to the last digits a double holds: its density, its cumulative and the inverse
// of the cumulative. The cumulative is Marsaglia's series near the middle and Laplace's continued fraction for the
// tails, so a far left tail keeps its digits; the inverse is Acklam's rational approximation, good to 1.15e-9,
// refined by one Newton step on the cumulative.

const ROOT_TWO_PI = Math.sqrt(2 * Math.PI);

// Past this distance from the middle the continued fraction converges in under a hundred steps, and the series
// would lose digits taking its tail from 0.5.
const TAIL = 2;

export function normalDensity(z: number): number {
    return Math.exp(-0.5 * z * z) / ROOT_TWO_PI;
}

export function normalCumulative(z: number): number {
    const t = Math.abs(z);
    if (t < TAIL) {
        // 0.5 + density × (z + z³/3 + z⁵/(3·5) + …), every term of one sign.
        let sum = z;
        let term = z;
        for (let n = 3; Math.abs(term) > 1e-17 * Math.abs(sum); n += 2) {
            term *= (z * z) / n;
            sum += term;
        }
        return 0.5 + normalDensity(z) * sum;
    }
    // The area past t is density × 1/(t+1/(t+2/(t+3/(t+…)))), worked out by Lentz's method: at t = 2 it settles
    // in 99 steps, further out in fewer.
    let fraction = t;
    let c = t;
    let d = 0;
    for (let k = 1; k < 200; k += 1) {
        d = 1 / (t + k * d);
        c = t + k / c;
        const step = c * d;
        fraction *= step;
        if (Math.abs(step - 1) <= Number.EPSILON) break;
    }
    const tail = normalDensity(t) / fraction;
    return z < 0 ? tail : 1 - tail;
}

// Acklam's coefficients: the middle from LOW to 0.5, and the lower tail below it.
const LOW = 0.02425;
const A = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1,
    2.506628277459239,
];
const B = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
const C = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968,
    2.938163982698783,
];
const D = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];

// The z whose cumulative is `p`, for 0 < p < 1. The upper half mirrors the lower, where 1 - p is exact.
export function normalInverse(p: number): number {
    if (p > 0.5) return -normalInverse(1 - p);
    let x: number;
    if (p < LOW) {
        const q = Math.sqrt(-2 * Math.log(p));
        x =
            (((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5]) /
            ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1);
    } else {
        const q = p - 0.5;
        const r = q * q;
        x =
            ((((((A[0] * r + A[1]) * r + A[2]) * r + A[3]) * r + A[4]) * r + A[5]) * q) /
            (((((B[0] * r + B[1]) * r + B[2]) * r + B[3]) * r + B[4]) * r + 1);
    }
    const u = (normalCumulative(x) - p) / normalDensity(x);
    return x - u;
}
