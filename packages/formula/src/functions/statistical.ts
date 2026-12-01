// The statistical functions, such as a count, an average, a rank or the spread of a set. Each takes what the call
// wrapper found for it: every number of its arguments, the cells that meet its criteria, the numbers beside those,
// two ranges paired place by place, or a whole table read as numbers, as TREND takes its x's and y's. The
// arithmetic several of them share is the statistics kernel's.

import { DIV0, NA, NUM, REF, VALUE } from '../values/errors';
import { normalCumulative, normalDensity, normalInverse } from '../values/normal';
import { rootOfProduct } from '../values/powers';
import { coDeviations, interpolated, mean, squaredDeviations } from '../values/statistics';
import { isError } from '../values/value';
import type { Numbers, Pairs, Room, Table } from './registry';
import {
    BLANKS,
    BOOLEAN,
    COUNTED,
    cells,
    FILLED,
    fn,
    INTEGER,
    MATCHED,
    MODES,
    NUMBER,
    NUMBERS,
    NUMBERS_A,
    optional,
    PAIRS,
    ROOM,
    referring,
    rest,
    skippable,
    TABLE,
    WHERE,
} from './registry';

// The value met most often, and of several met equally often the one that is written first. With no value met
// twice there is none.
function mode(numbers: Numbers) {
    const list = numbers.list();
    const met = new Map<number, number>();
    let most = 1;
    for (const number of list) {
        const times = (met.get(number) ?? 0) + 1;
        met.set(number, times);
        if (times > most) most = times;
    }
    return most === 1 ? NA : (list.find((number) => met.get(number) === most) ?? NA);
}

function average(numbers: Numbers) {
    return numbers.count() === 0 ? DIV0 : numbers.sum() / numbers.count();
}

function largest(numbers: Numbers) {
    return numbers.count() === 0 ? 0 : numbers.max();
}

function smallest(numbers: Numbers) {
    return numbers.count() === 0 ? 0 : numbers.min();
}

// From the largest down, or with an order that is not 0 from the smallest up. A number the range does not hold has
// no rank.
function rank(value: number, numbers: Numbers, order: number) {
    return numbers.rank(value, order !== 0, false) || NA;
}

// The quarter is cut to a whole number after its sign is tested: QUARTILE(D1:D8,-0.5) is #NUM!.
function quartile(numbers: Numbers, quarter: number) {
    return quarter < 0 ? NUM : percentile(numbers, Math.trunc(quarter) / 4);
}

// From the smallest number at 0 to the largest at 1.
function percentile(numbers: Numbers, k: number) {
    const sorted = numbers.sorted();
    return k < 0 || k > 1 || sorted.length === 0 ? NUM : interpolated(sorted, k * (sorted.length - 1));
}

// As if one more number lay on each side: a k that falls before the smallest or past the largest has no answer.
function percentileBetween(numbers: Numbers, k: number) {
    const sorted = numbers.sorted();
    const place = k * (sorted.length + 1);
    return place < 1 || place > sorted.length ? NUM : interpolated(sorted, place - 1);
}

// `less` is 1 for a sample and 0 for a whole population. Numbers whose squares no number holds are #NUM! as in
// Excel, even one alone and equal ones, which lie at no distance from their mean.
function variance(numbers: Numbers, less: number) {
    const values = numbers.list();
    if (values.reduce((sum, value) => sum + value * value, 0) === Number.POSITIVE_INFINITY) return NUM;
    return values.length <= less ? DIV0 : squaredDeviations(values) / (values.length - less);
}

function deviation(numbers: Numbers, less: number) {
    const spread = variance(numbers, less);
    return isError(spread) ? spread : Math.sqrt(spread);
}

function covariance({ xs, ys }: Pairs, less: number) {
    return xs.length <= less ? DIV0 : coDeviations(xs, ys) / (xs.length - less);
}

// The first argument holds the y values: how much they rise per step of the second.
function slope({ xs, ys }: Pairs) {
    const spread = squaredDeviations(ys);
    return spread === 0 ? DIV0 : coDeviations(xs, ys) / spread;
}

// The y of the line through the pairs at `x`; at 0 it is where the line crosses.
function onLine(x: number, pairs: Pairs) {
    const rise = slope(pairs);
    return isError(rise) ? rise : mean(pairs.xs) - rise * mean(pairs.ys) + rise * x;
}

// The covariance over the product of the deviations, of a sample when `less` is 1 and of a population when 0. The
// count divides the covariance and both variances first and each variance has its own root: Excel's last digit.
function correlation({ xs, ys }: Pairs, less: number) {
    const spreadX = squaredDeviations(xs);
    const spreadY = squaredDeviations(ys);
    // A side that does not vary, and no pair at all, leave nothing to divide by.
    if (spreadX * spreadY === 0) return DIV0;
    if (!Number.isFinite(spreadX * spreadY)) return NUM;
    const count = xs.length - less;
    return coDeviations(xs, ys) / count / (Math.sqrt(spreadX / count) * Math.sqrt(spreadY / count));
}

// The squares of the first side, plus or minus those of the second, added pair by pair. No pair at all is
// #DIV/0!, as Excel has it for SUMXMY2.
function squares({ xs, ys }: Pairs, sign: number) {
    if (xs.length === 0) return DIV0;
    let sum = 0;
    for (let i = 0; i < xs.length; i += 1) sum += xs[i] ** 2 + sign * ys[i] ** 2;
    return sum;
}

// The known x's are one variable when they have the y's shape, else one per column beside a column of y's or one
// per row under a row of them, and the new x's then have as many columns or rows. Left out, the x's are 1, 2, 3
// and so on, and the new x's are the known ones.
function trend(knownYs: Table, knownXs: Table | undefined, newXs: Table | undefined, constant: boolean, room: Room) {
    const ys = knownYs.numbers();
    if (!(ys instanceof Float64Array)) return ys;
    const xs = knownXs === undefined ? ys.map((_, at) => at + 1) : knownXs.numbers();
    if (!(xs instanceof Float64Array)) return xs;
    const rows = knownXs?.rows ?? knownYs.rows;
    const columns = knownXs?.columns ?? knownYs.columns;
    const simple = rows === knownYs.rows && columns === knownYs.columns;
    const down = !simple && knownYs.columns === 1 && rows === knownYs.rows;
    if (!simple && !down && (knownYs.rows !== 1 || columns !== knownYs.columns)) return REF;
    const k = simple ? 1 : down ? columns : rows;
    // A point is a row of a column of y's, else a place: its variables lie along it, or down a row of y's.
    const step = down ? k : 1;
    const weights = leastSquares(xs, step, simple ? 0 : down ? 1 : columns, ys, k, constant);
    const at = newXs === undefined ? xs : newXs.numbers();
    if (!(at instanceof Float64Array)) return at;
    const newRows = newXs?.rows ?? rows;
    const newColumns = newXs?.columns ?? columns;
    if (!simple && (down ? newColumns : newRows) !== k) return REF;
    // Each point is read before its answer is written over it, and no later point reads that place.
    const points = simple ? at.length : down ? newRows : newColumns;
    const stride = simple ? 0 : down ? 1 : newColumns;
    for (let i = 0; i < points; i += 1) {
        let y = weights[k];
        for (let j = 0; j < k; j += 1) y += weights[j] * at[i * step + j * stride];
        at[i] = y;
    }
    return room.block(
        down ? points : simple ? newRows : 1,
        down ? 1 : simple ? newColumns : points,
        at.subarray(0, points),
    );
}

// Below a variable's own spread by this share, what is left of it once the ones before it are taken out is the
// noise of the arithmetic, and the variable adds nothing.
const NOTHING_NEW = 1e-13;

// The weights of the least-squares fit of `ys` on the variables, the intercept last. The value of variable `j` at
// point `i` is `xs[i * step + j * stride]`. A variable that adds nothing to the ones before it, one that does not
// vary included, gets no weight, as Excel drops it: through one point the line does not rise.
function leastSquares(xs: Float64Array, step: number, stride: number, ys: Float64Array, k: number, constant: boolean) {
    const n = ys.length;
    const middles = new Float64Array(k);
    for (let j = 0; constant && j < k; j += 1) {
        let sum = 0;
        let varies = false;
        for (let i = 0; i < n; i += 1) {
            sum += xs[i * step + j * stride];
            varies ||= xs[i * step + j * stride] !== xs[j * stride];
        }
        middles[j] = varies ? sum / n : xs[j * stride];
    }
    const middleY = constant ? mean(ys) : 0;
    // The normal equations, of the deviations from the means when the line has an intercept.
    const square = new Float64Array(k * k);
    const right = new Float64Array(k);
    for (let j = 0; j < k; j += 1) {
        for (let i = 0; i < n; i += 1) {
            const x = xs[i * step + j * stride] - middles[j];
            right[j] += x * (ys[i] - middleY);
            for (let l = j; l < k; l += 1) square[j * k + l] += x * (xs[i * step + l * stride] - middles[l]);
        }
        for (let l = 0; l < j; l += 1) square[j * k + l] = square[l * k + j];
    }
    const spreads = Array.from({ length: k }, (_, j) => square[j * k + j]);
    for (let j = 0; j < k; j += 1) {
        const pivot = square[j * k + j];
        // A dropped variable is marked by a pivot of 0, which no kept one has.
        if (pivot <= spreads[j] * NOTHING_NEW) {
            square[j * k + j] = 0;
            continue;
        }
        for (let i = j + 1; i < k; i += 1) {
            const factor = square[i * k + j] / pivot;
            for (let l = j; l < k; l += 1) square[i * k + l] -= factor * square[j * k + l];
            right[i] -= factor * right[j];
        }
    }
    const weights = new Float64Array(k + 1);
    let intercept = middleY;
    for (let j = k - 1; j >= 0; j -= 1) {
        if (square[j * k + j] === 0) continue;
        let rest = right[j];
        for (let l = j + 1; l < k; l += 1) rest -= square[j * k + l] * weights[l];
        weights[j] = rest / square[j * k + j];
        intercept -= weights[j] * middles[j];
    }
    weights[k] = intercept;
    return weights;
}

// Of the normal distribution with its mean and spread: the area left of x, or the height of the curve at x.
function normal(x: number, middle: number, spread: number, cumulative: boolean) {
    if (spread <= 0) return NUM;
    const z = (x - middle) / spread;
    return cumulative ? normalCumulative(z) : normalDensity(z) / spread;
}

// The x left of which the area under the normal curve is p.
function normalAt(p: number, middle: number, spread: number) {
    return p <= 0 || p >= 1 || spread <= 0 ? NUM : middle + spread * normalInverse(p);
}

export const STATISTICAL = [
    fn('AVERAGE', [rest(NUMBERS)], average),
    fn('AVERAGEA', [rest(NUMBERS_A)], average),
    fn('MAX', [rest(NUMBERS)], largest),
    fn('MAXA', [rest(NUMBERS_A)], largest),
    fn('MIN', [rest(NUMBERS)], smallest),
    fn('MINA', [rest(NUMBERS_A)], smallest),
    // With no number at all the middle is no number, which is #NUM!.
    fn('MEDIAN', [rest(referring(NUMBERS, VALUE))], (numbers) => {
        const sorted = numbers.sorted();
        const half = sorted.length >> 1;
        return sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
    }),
    // LARGE rounds a place that is no whole number up and SMALL cuts it, so 1.5 is the second largest and the
    // smallest.
    fn('LARGE', [referring(NUMBERS, VALUE), NUMBER], (numbers, k) => {
        const sorted = numbers.sorted();
        return k < 1 || k > sorted.length ? NUM : sorted[sorted.length - Math.ceil(k)];
    }),
    fn('SMALL', [referring(NUMBERS, VALUE), NUMBER], (numbers, k) => {
        const sorted = numbers.sorted();
        return k < 1 || k > sorted.length ? NUM : sorted[Math.trunc(k) - 1];
    }),
    fn('RANK', [NUMBER, cells(NUMBERS), optional(NUMBER, 0)], rank),
    fn('RANK.EQ', [NUMBER, cells(NUMBERS), optional(NUMBER, 0)], rank),
    // Equal numbers share the mean of their ranks, where RANK gives each the first of them.
    fn(
        'RANK.AVG',
        [NUMBER, cells(NUMBERS), optional(NUMBER, 0)],
        (value, numbers, order) => numbers.rank(value, order !== 0, true) || NA,
    ),
    fn('PERCENTILE', [referring(NUMBERS, VALUE), NUMBER], percentile),
    fn('PERCENTILE.INC', [referring(NUMBERS, VALUE), NUMBER], percentile),
    fn('PERCENTILE.EXC', [referring(NUMBERS, VALUE), NUMBER], percentileBetween),
    fn('QUARTILE', [referring(NUMBERS, VALUE), NUMBER], quartile),
    fn('QUARTILE.INC', [referring(NUMBERS, VALUE), NUMBER], quartile),
    fn('QUARTILE.EXC', [referring(NUMBERS, VALUE), INTEGER], (numbers, quarter) =>
        percentileBetween(numbers, quarter / 4),
    ),
    fn('VAR', [rest(NUMBERS)], (numbers) => variance(numbers, 1)),
    fn('VAR.S', [rest(NUMBERS)], (numbers) => variance(numbers, 1)),
    fn('VARA', [rest(NUMBERS_A)], (numbers) => variance(numbers, 1)),
    fn('VARP', [rest(NUMBERS)], (numbers) => variance(numbers, 0)),
    fn('VAR.P', [rest(NUMBERS)], (numbers) => variance(numbers, 0)),
    fn('VARPA', [rest(NUMBERS_A)], (numbers) => variance(numbers, 0)),
    fn('STDEV', [rest(NUMBERS)], (numbers) => deviation(numbers, 1)),
    fn('STDEV.S', [rest(NUMBERS)], (numbers) => deviation(numbers, 1)),
    fn('STDEVA', [rest(NUMBERS_A)], (numbers) => deviation(numbers, 1)),
    fn('STDEVP', [rest(NUMBERS)], (numbers) => deviation(numbers, 0)),
    fn('STDEV.P', [rest(NUMBERS)], (numbers) => deviation(numbers, 0)),
    fn('STDEVPA', [rest(NUMBERS_A)], (numbers) => deviation(numbers, 0)),
    // Of no number at all the mean is no number, which is #NUM!.
    fn('AVEDEV', [rest(NUMBERS)], (numbers) => {
        const values = numbers.list();
        const middle = mean(values);
        return values.reduce((sum, value) => sum + Math.abs(value - middle), 0) / values.length;
    }),
    fn('DEVSQ', [rest(NUMBERS)], (numbers) => (numbers.count() === 0 ? NUM : squaredDeviations(numbers.list()))),
    fn('GEOMEAN', [rest(NUMBERS)], (numbers) =>
        numbers.count() === 0 || numbers.min() <= 0 ? NUM : rootOfProduct(numbers.list()),
    ),
    fn('HARMEAN', [rest(referring(NUMBERS, VALUE))], (numbers) => {
        if (numbers.count() === 0) return NA;
        return numbers.min() <= 0 ? NUM : numbers.count() / numbers.list().reduce((sum, value) => sum + 1 / value, 0);
    }),
    fn('CORREL', [PAIRS], (pairs) => correlation(pairs, 0)),
    fn('PEARSON', [PAIRS], (pairs) => correlation(pairs, 0)),
    // Of a sample, where CORREL is of a population: its square differs from CORREL's in the last digit.
    fn('RSQ', [PAIRS], (pairs) => {
        const together = correlation(pairs, 1);
        return isError(together) ? together : together * together;
    }),
    fn('COVAR', [PAIRS], (pairs) => covariance(pairs, 0)),
    fn('COVARIANCE.P', [PAIRS], (pairs) => covariance(pairs, 0)),
    fn('COVARIANCE.S', [PAIRS], (pairs) => covariance(pairs, 1)),
    fn('SLOPE', [PAIRS], slope),
    fn('INTERCEPT', [PAIRS], (pairs) => onLine(0, pairs)),
    fn('FORECAST', [NUMBER, PAIRS], onLine),
    fn('FORECAST.LINEAR', [NUMBER, PAIRS], onLine),
    fn('TREND', [TABLE, skippable(TABLE), skippable(TABLE), optional(BOOLEAN, true), ROOM], trend),
    // How far the y values, the first argument, lie from the line through the pairs.
    fn('STEYX', [PAIRS], ({ xs, ys }) => {
        const spread = squaredDeviations(ys);
        // Two pairs lie on their line and leave nothing to divide by.
        if (spread === 0 || xs.length < 3) return DIV0;
        return Math.sqrt((squaredDeviations(xs) - coDeviations(xs, ys) ** 2 / spread) / (xs.length - 2));
    }),
    fn('SUMXMY2', [PAIRS], ({ xs, ys }) => {
        if (xs.length === 0) return DIV0;
        let sum = 0;
        for (let i = 0; i < xs.length; i += 1) sum += (xs[i] - ys[i]) ** 2;
        return sum;
    }),
    fn('SUMX2MY2', [PAIRS], (pairs) => squares(pairs, -1)),
    fn('SUMX2PY2', [PAIRS], (pairs) => squares(pairs, 1)),
    fn('COUNT', [rest(COUNTED)], (numbers) => numbers.count()),
    fn('COUNTA', [rest(FILLED)], (values) => values.count()),
    fn('COUNTBLANK', [BLANKS], (blanks) => blanks.count),
    fn('COUNTIF', [WHERE], (where) => where.count),
    fn('COUNTIFS', [rest(WHERE)], (where) => where.count),
    fn('AVERAGEIF', [WHERE, optional(MATCHED)], (_where, numbers) => average(numbers)),
    fn('AVERAGEIFS', [MATCHED, rest(WHERE)], average),
    fn('MAXIFS', [MATCHED, rest(WHERE)], largest),
    fn('MINIFS', [MATCHED, rest(WHERE)], smallest),
    fn('NORM.DIST', [NUMBER, NUMBER, NUMBER, BOOLEAN], normal),
    fn('NORMDIST', [NUMBER, NUMBER, NUMBER, BOOLEAN], normal),
    fn('NORM.S.DIST', [NUMBER, BOOLEAN], (z, cumulative) => normal(z, 0, 1, cumulative)),
    fn('NORMSDIST', [NUMBER], normalCumulative),
    fn('NORM.INV', [NUMBER, NUMBER, NUMBER], normalAt),
    fn('NORMINV', [NUMBER, NUMBER, NUMBER], normalAt),
    fn('NORM.S.INV', [NUMBER], (p) => normalAt(p, 0, 1)),
    fn('NORMSINV', [NUMBER], (p) => normalAt(p, 0, 1)),
    fn('MODE', [rest(MODES)], mode),
    fn('MODE.SNGL', [rest(MODES)], mode),
];
