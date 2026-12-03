// The functions a user is offered: every function the engine computes and nothing else, so a name offered never
// evaluates to #NAME?. The formula editor reads them for its suggestions and the hint under a typed function, and
// Insert function lists them by category. A function with no help text below is offered by its name under Other.
// Which arguments are optional or repeat comes from the engine's arity, so the help names and explains them only.

import { FUNCTION_ARITY } from '@workspace/formula/names';
import { MAX_ARGUMENTS } from '@workspace/formula/text';

type HelpParam = { name: string; detail: string; example: string };

type Help = { n: string; t: number; d: string; a: string; p: HelpParam[] };

export type FormulaFunctionParam = HelpParam & { optional: boolean; repeats: boolean };

export type FormulaFunctionEntry = Omit<Help, 'p'> & { p: FormulaFunctionParam[] };

// The categories Insert function offers. Their ids are FUNCTION_LIST's `t`.
export const FUNCTION_CATEGORIES: readonly { id: number; name: string }[] = [
    { id: 0, name: 'Math' },
    { id: 1, name: 'Statistical' },
    { id: 2, name: 'Lookup' },
    { id: 6, name: 'Date' },
    { id: 10, name: 'Logical' },
    { id: 11, name: 'Operator' },
    { id: 12, name: 'Text' },
    { id: 14, name: 'Array' },
    { id: 15, name: 'Information' },
    { id: -1, name: 'Other' },
];

const HELP: Help[] = [
    {
        n: 'SUMIF',
        t: 0,
        d: 'Returns a conditional sum across a range.',
        a: 'A conditional sum across a range.',
        p: [
            { name: 'range', detail: 'The range which is tested against `criterion`.', example: 'A1:A10' },
            { name: 'criterion', detail: 'The pattern or test to apply to `range`.', example: '">20"' },
            { name: 'sum_range', detail: 'The range to be summed, if different from `range`.', example: 'B1:B10' },
        ],
    },
    {
        n: 'TAN',
        t: 0,
        d: 'Returns the tangent of an angle provided in radians.',
        a: 'Tangent of an angle provided in radians.',
        p: [{ name: 'angle', detail: 'The angle to find the tangent of, in radians.', example: '45*PI()/180' }],
    },
    {
        n: 'TANH',
        t: 0,
        d: 'Returns the hyperbolic tangent of any real number.',
        a: 'Hyperbolic tangent of any real number.',
        p: [{ name: 'value', detail: 'Any real value to calculate the hyperbolic tangent of.', example: 'A2' }],
    },
    {
        n: 'CEILING',
        t: 0,
        d: 'Rounds a number up to the nearest integer multiple of specified significance `factor`.',
        a: 'Rounds number up to nearest multiple of a factor.',
        p: [
            {
                name: 'value',
                detail: 'The value to round up to the nearest integer multiple of `factor`.',
                example: '23.25',
            },
            { name: 'factor', detail: 'The number to whose multiples `value` will be rounded.', example: '0.1' },
        ],
    },
    {
        n: 'ATAN',
        t: 0,
        d: 'Returns the inverse tangent of a value, in radians.',
        a: 'Inverse tangent of a value, in radians.',
        p: [{ name: 'value', detail: 'The value for which to calculate the inverse tangent.', example: '0' }],
    },
    {
        n: 'ASINH',
        t: 0,
        d: 'Returns the inverse hyperbolic sine of a number.',
        a: 'Inverse hyperbolic sine of a number.',
        p: [{ name: 'value', detail: 'The value for which to calculate the inverse hyperbolic sine.', example: '0.9' }],
    },
    {
        n: 'ABS',
        t: 0,
        d: 'Returns the absolute value of a number.',
        a: 'Absolute value of a number.',
        p: [{ name: 'value', detail: 'The number of which to return the absolute value.', example: '-2' }],
    },
    {
        n: 'ACOS',
        t: 0,
        d: 'Returns the inverse cosine of a value, in radians.',
        a: 'Inverse cosine of a value, in radians.',
        p: [
            {
                name: 'value',
                detail: 'The value for which to calculate the inverse cosine. Must be between `-1` and `1`, inclusive.',
                example: '0',
            },
        ],
    },
    {
        n: 'ACOSH',
        t: 0,
        d: 'Returns the inverse hyperbolic cosine of a number.',
        a: 'Inverse hyperbolic cosine of a number.',
        p: [
            {
                name: 'value',
                detail: 'The value for which to calculate the inverse hyperbolic cosine. Must be greater than or equal to `1`.',
                example: '2',
            },
        ],
    },
    {
        n: 'MULTINOMIAL',
        t: 0,
        d: "Returns the factorial of the sum of values divided by the product of the values' factorials.",
        a: 'Multinomial distribution function.',
        p: [
            { name: 'value1', detail: 'The first value or range to consider.', example: '1' },
            { name: 'value2', detail: 'Additional values or ranges to consider.', example: '2' },
        ],
    },
    {
        n: 'ATANH',
        t: 0,
        d: 'Returns the inverse hyperbolic tangent of a number.',
        a: 'Inverse hyperbolic tangent of a number.',
        p: [
            {
                name: 'value',
                detail: 'The value for which to calculate the inverse hyperbolic tangent. Must be between -1 and 1, exclusive.',
                example: '0.9',
            },
        ],
    },
    {
        n: 'ATAN2',
        t: 0,
        d: 'Returns the angle between the x-axis and a line segment from the origin (0,0) to specified coordinate pair (`x`,`y`), in radians.',
        a: 'Arctangent of a value.',
        p: [
            {
                name: 'x',
                detail: 'The x coordinate of the endpoint of the line segment for which to calculate the angle from the x-axis.',
                example: '4',
            },
            {
                name: 'y',
                detail: 'The y coordinate of the endpoint of the line segment for which to calculate the angle from the x-axis.',
                example: '3',
            },
        ],
    },
    {
        n: 'COUNTBLANK',
        t: 1,
        d: 'Returns the number of empty values in a list of values and ranges.',
        a: 'Number of empty values.',
        p: [
            {
                name: 'value1',
                detail: 'The first value or range in which to count the number of blanks.',
                example: 'A2:C100',
            },
        ],
    },
    {
        n: 'COSH',
        t: 0,
        d: 'Returns the hyperbolic cosine of any real number.',
        a: 'Hyperbolic cosine of any real number.',
        p: [{ name: 'value', detail: 'Any real value to calculate the hyperbolic cosine of.', example: 'A2' }],
    },
    {
        n: 'INT',
        t: 0,
        d: 'Rounds a number down to the nearest integer that is less than or equal to it.',
        a: 'Rounds number down to nearest integer.',
        p: [{ name: 'value', detail: 'The value to round down to the nearest integer.', example: '99.44' }],
    },
    {
        n: 'ISEVEN',
        t: 0,
        d: 'Checks whether the provided value is even.',
        a: 'Whether the provided value is even.',
        p: [{ name: 'value', detail: 'The value to be verified as even.', example: '4' }],
    },
    {
        n: 'ISODD',
        t: 0,
        d: 'Checks whether the provided value is odd.',
        a: 'Whether the provided value is odd.',
        p: [{ name: 'value', detail: 'The value to be verified as odd.', example: '4' }],
    },
    {
        n: 'LCM',
        t: 0,
        d: 'Returns the least common multiple of one or more integers.',
        a: 'Least common multiple of one or more integers.',
        p: [
            {
                name: 'value1',
                detail: 'The first value or range whose factors to consider in a calculation to find the least common multiple.',
                example: 'A2:A5',
            },
            {
                name: 'value2',
                detail: 'Additional values or ranges whose factors to consider to find the least common multiple.',
                example: '3',
            },
        ],
    },
    {
        n: 'LN',
        t: 0,
        d: "Returns the logarithm of a number, base e (Euler's number).",
        a: "The logarithm of a number, base e (euler's number).",
        p: [{ name: 'value', detail: 'The value for which to calculate the logarithm, base e.', example: '100' }],
    },
    {
        n: 'LOG',
        t: 0,
        d: 'Returns the logarithm of a number with respect to a base.',
        a: 'The logarithm of a number with respect to a base.',
        p: [
            { name: 'value', detail: 'The value for which to calculate the logarithm.', example: '128' },
            { name: 'base', detail: 'The base to use for calculation of the logarithm.', example: '2' },
        ],
    },
    {
        n: 'LOG10',
        t: 0,
        d: 'Returns the logarithm of a number, base 10.',
        a: 'The logarithm of a number, base 10.',
        p: [{ name: 'value', detail: 'The value for which to calculate the logarithm, base 10.', example: '100' }],
    },
    {
        n: 'MOD',
        t: 0,
        d: 'Returns the result of the modulo operator, the remainder after a division operation.',
        a: 'Modulo (remainder) operator.',
        p: [
            { name: 'dividend', detail: 'The number to be divided to find the remainder.', example: '10' },
            { name: 'divisor', detail: 'The number to divide by.', example: '4' },
        ],
    },
    {
        n: 'MROUND',
        t: 0,
        d: 'Rounds one number to the nearest integer multiple of another.',
        a: 'Rounds a number to the nearest integer multiple.',
        p: [
            { name: 'value', detail: 'The number to round to the nearest integer multiple of another.', example: '21' },
            { name: 'factor', detail: 'The number to whose multiples `value` will be rounded.', example: '14' },
        ],
    },
    {
        n: 'ODD',
        t: 0,
        d: 'Rounds a number up to the nearest odd integer.',
        a: 'Rounds a number up to the nearest odd integer.',
        p: [{ name: 'value', detail: 'The value to round to the next greatest odd number.', example: '2' }],
    },
    {
        n: 'SUMSQ',
        t: 0,
        d: 'Returns the sum of the squares of a series of numbers and/or cells.',
        a: 'Sum of squares.',
        p: [
            { name: 'value1', detail: 'The first number or range whose squares to add together.', example: 'A2:A100' },
            {
                name: 'value2',
                detail: 'Additional numbers or ranges whose squares to add to the square(s) of `value1`.',
                example: '2',
            },
        ],
    },
    {
        n: 'COMBIN',
        t: 0,
        d: 'Returns the number of ways to choose some number of objects from a pool of a given size of objects.',
        a: 'Number of combinations from a set of objects.',
        p: [
            { name: 'n', detail: 'The size of the pool of objects to choose from.', example: '4' },
            { name: 'k', detail: 'The number of objects to choose.', example: '2' },
        ],
    },
    {
        n: 'SUM',
        t: 0,
        d: 'Returns the sum of a series of numbers and/or cells.',
        a: 'Sum of a series of numbers and/or cells.',
        p: [
            { name: 'value1', detail: 'The first number or range to add together.', example: 'A2:A100' },
            { name: 'value2', detail: 'Additional numbers or ranges to add to `value1`.', example: '2' },
        ],
    },
    {
        n: 'SUBTOTAL',
        t: 0,
        d: 'Returns a subtotal for a vertical range of cells using a specified aggregation function.',
        a: 'Subtotal for a range using a specific function.',
        p: [
            { name: 'function_code', detail: 'The function to use in subtotal aggregation.', example: '1' },
            { name: 'range1', detail: 'The first range over which to calculate a subtotal.', example: 'A2:A5' },
            { name: 'range2', detail: 'Additional ranges over which to calculate subtotals.', example: 'B2:B8' },
        ],
    },
    {
        n: 'ASIN',
        t: 0,
        d: 'Returns the inverse sine of a value, in radians.',
        a: 'Inverse sine of a value, in radians.',
        p: [
            {
                name: 'value',
                detail: 'The value for which to calculate the inverse sine. Must be between `-1` and `1`, inclusive.',
                example: '0',
            },
        ],
    },
    {
        n: 'COUNTIF',
        t: 1,
        d: 'Returns a conditional count across a range.',
        a: 'A conditional count across a range.',
        p: [
            { name: 'range', detail: 'The range that is tested against `criterion`.', example: 'A1:A10' },
            { name: 'criterion', detail: 'The pattern or test to apply to `range`.', example: '">20"' },
        ],
    },
    {
        n: 'RADIANS',
        t: 0,
        d: 'Converts an angle value in degrees to radians.',
        a: 'Converts an angle value in degrees to radians.',
        p: [{ name: 'angle', detail: 'The angle to convert from degrees to radians.', example: '180' }],
    },
    {
        n: 'RAND',
        t: 0,
        d: 'Returns a random number between 0 inclusive and 1 exclusive.',
        a: 'A random number between 0 inclusive and 1 exclusive.',
        p: [],
    },
    {
        n: 'DEGREES',
        t: 0,
        d: 'Converts an angle value in radians to degrees.',
        a: 'Converts an angle value in radians to degrees.',
        p: [{ name: 'angle', detail: 'The angle to convert from radians to degrees.', example: 'PI()' }],
    },
    {
        n: 'EVEN',
        t: 0,
        d: 'Rounds a number up to the nearest even integer.',
        a: 'Rounds a number up to the nearest even integer.',
        p: [{ name: 'value', detail: 'The value to round to the next greatest even number.', example: '3' }],
    },
    {
        n: 'EXP',
        t: 0,
        d: "Returns Euler's number, e (~2.718) raised to a power.",
        a: "Euler's number, e (~2.718) raised to a power.",
        p: [{ name: 'exponent', detail: 'The exponent to raise e to.', example: '2' }],
    },
    {
        n: 'FACT',
        t: 0,
        d: 'Returns the factorial of a number.',
        a: 'Factorial of a number.',
        p: [
            {
                name: 'value',
                detail: 'The number or reference to a number whose factorial will be calculated and returned.',
                example: '3',
            },
        ],
    },
    {
        n: 'PI',
        t: 0,
        d: 'Returns the value of Pi to 14 decimal places.',
        a: 'The number pi.',
        p: [],
    },
    {
        n: 'FLOOR',
        t: 0,
        d: 'Rounds a number down to the nearest integer multiple of specified significance `factor`.',
        a: 'Rounds number down to nearest multiple of a factor.',
        p: [
            {
                name: 'value',
                detail: 'The value to round down to the nearest integer multiple of `factor`.',
                example: '23.25',
            },
            { name: 'factor', detail: 'The number to whose multiples `value` will be rounded.', example: '0.1' },
        ],
    },
    {
        n: 'CEILING.MATH',
        t: 0,
        d: 'Rounds a number up to the nearest integer or multiple of `significance`.',
        a: 'Round up to a multiple.',
        p: [
            { name: 'number', detail: 'The value to round.', example: '24.3' },
            { name: 'significance', detail: 'The multiple to round to. `1` by default.', example: '5' },
            {
                name: 'mode',
                detail: 'For a negative `number`, a nonzero `mode` rounds away from zero. By default it rounds toward zero.',
                example: '0',
            },
        ],
    },
    {
        n: 'CEILING.PRECISE',
        t: 0,
        d: 'Rounds a number up to the nearest integer or multiple of `significance`, whatever its sign.',
        a: 'Round up to a multiple.',
        p: [
            { name: 'number', detail: 'The value to round.', example: '4.3' },
            {
                name: 'significance',
                detail: 'The multiple to round to, its sign ignored. `1` by default.',
                example: '2',
            },
        ],
    },
    {
        n: 'ISO.CEILING',
        t: 0,
        d: 'Rounds a number up to the nearest integer or multiple of `significance`, whatever its sign.',
        a: 'Round up to a multiple.',
        p: [
            { name: 'number', detail: 'The value to round.', example: '4.3' },
            {
                name: 'significance',
                detail: 'The multiple to round to, its sign ignored. `1` by default.',
                example: '2',
            },
        ],
    },
    {
        n: 'FLOOR.MATH',
        t: 0,
        d: 'Rounds a number down to the nearest integer or multiple of `significance`.',
        a: 'Round down to a multiple.',
        p: [
            { name: 'number', detail: 'The value to round.', example: '24.3' },
            { name: 'significance', detail: 'The multiple to round to. `1` by default.', example: '5' },
            {
                name: 'mode',
                detail: 'For a negative `number`, a nonzero `mode` rounds toward zero. By default it rounds away from zero.',
                example: '0',
            },
        ],
    },
    {
        n: 'FLOOR.PRECISE',
        t: 0,
        d: 'Rounds a number down to the nearest integer or multiple of `significance`, whatever its sign.',
        a: 'Round down to a multiple.',
        p: [
            { name: 'number', detail: 'The value to round.', example: '4.3' },
            {
                name: 'significance',
                detail: 'The multiple to round to, its sign ignored. `1` by default.',
                example: '2',
            },
        ],
    },
    {
        n: 'GCD',
        t: 0,
        d: 'Returns the greatest common divisor of one or more integers.',
        a: 'Greatest common divisor of one or more integers.',
        p: [
            {
                name: 'value1',
                detail: 'The first value or range whose factors to consider in a calculation to find the greatest common divisor.',
                example: 'A2:A5',
            },
            {
                name: 'value2',
                detail: 'Additional values or ranges whose factors to consider to find the greatest common divisor.',
                example: '96',
            },
        ],
    },
    {
        n: 'RANDBETWEEN',
        t: 0,
        d: 'Returns a uniformly random integer between two values, inclusive.',
        a: 'Random integer between two values, inclusive.',
        p: [
            { name: 'low', detail: 'The low end of the random range.', example: '1' },
            { name: 'high', detail: 'The high end of the random range.', example: '10' },
        ],
    },
    {
        n: 'ROUND',
        t: 0,
        d: 'Rounds a number to a certain number of decimal places according to standard rules.',
        a: 'Rounds a number according to standard rules.',
        p: [
            { name: 'value', detail: 'The value to round to `places` number of places.', example: '99.44' },
            { name: 'places', detail: 'The number of decimal places to which to round.', example: '1' },
        ],
    },
    {
        n: 'ROUNDDOWN',
        t: 0,
        d: 'Rounds a number to a certain number of decimal places, always rounding down to the next valid increment.',
        a: 'Rounds down a number.',
        p: [
            {
                name: 'value',
                detail: 'The value to round to `places` number of places, always rounding down.',
                example: '99.44',
            },
            { name: 'places', detail: 'The number of decimal places to which to round.', example: '1' },
        ],
    },
    {
        n: 'ROUNDUP',
        t: 0,
        d: 'Rounds a number to a certain number of decimal places, always rounding up to the next valid increment.',
        a: 'Rounds up a number.',
        p: [
            {
                name: 'value',
                detail: 'The value to round to `places` number of places, always rounding up.',
                example: '99.44',
            },
            { name: 'places', detail: 'The number of decimal places to which to round.', example: '1' },
        ],
    },
    {
        n: 'SIGN',
        t: 0,
        d: 'Given an input number, returns `-1` if it is negative, `1` if positive, and `0` if it is zero.',
        a: 'Sign of a provided number (+/-/0).',
        p: [{ name: 'value', detail: 'The value whose sign will be evaluated.', example: '-42' }],
    },
    {
        n: 'SIN',
        t: 0,
        d: 'Returns the sine of an angle provided in radians.',
        a: 'Sine of an angle provided in radians.',
        p: [{ name: 'angle', detail: 'The angle to find the sine of, in radians.', example: 'PI()' }],
    },
    {
        n: 'SINH',
        t: 0,
        d: 'Returns the hyperbolic sine of any real number.',
        a: 'Hyperbolic sine of any real number.',
        p: [{ name: 'value', detail: 'Any real value to calculate the hyperbolic sine of.', example: 'A2' }],
    },
    {
        n: 'SQRT',
        t: 0,
        d: 'Returns the positive square root of a positive number.',
        a: 'Positive square root of a positive number.',
        p: [{ name: 'value', detail: 'The number for which to calculate the positive square root.', example: '9' }],
    },
    {
        n: 'COS',
        t: 0,
        d: 'Returns the cosine of an angle provided in radians.',
        a: 'Cosine of an angle provided in radians.',
        p: [{ name: 'angle', detail: 'The angle to find the cosine of, in radians.', example: 'PI()' }],
    },
    {
        n: 'TRUNC',
        t: 0,
        d: 'Truncates a number to a certain number of significant digits by omitting less significant digits.',
        a: 'Truncates a number.',
        p: [
            { name: 'value', detail: 'The value to be truncated.', example: '3.141592654' },
            {
                name: 'places',
                detail: 'The number of significant digits to the right of the decimal point to retain.',
                example: '2',
            },
        ],
    },
    {
        n: 'QUOTIENT',
        t: 0,
        d: 'Returns one number divided by another.',
        a: 'One number divided by another.',
        p: [
            { name: 'dividend', detail: 'The number to be divided.', example: '4' },
            { name: 'divisor', detail: 'The number to divide by.', example: '2' },
        ],
    },
    {
        n: 'POWER',
        t: 0,
        d: 'Returns a number raised to a power.',
        a: 'A number raised to a power.',
        p: [
            { name: 'base', detail: 'The number to raise to the `exponent` power.', example: '4' },
            { name: 'exponent', detail: 'The exponent to raise `base` to.', example: '0.5' },
        ],
    },
    {
        n: 'SUMIFS',
        t: 0,
        d: 'Returns the sum of a range depending on multiple criteria.',
        a: 'Sums a range depending on multiple criteria.',
        p: [
            { name: 'sum_range', detail: 'The range to sum.', example: 'A1:A10' },
            { name: 'criteria_range1', detail: 'The range to check against criterion1.', example: ' B1:B10' },
            { name: 'criterion1', detail: 'The pattern or test to apply to criteria_range1.', example: ' ">20"' },
            { name: 'criteria_range2', detail: 'Additional ranges to check.', example: ' C1:C10' },
        ],
    },
    {
        n: 'COUNTIFS',
        t: 1,
        d: 'Returns the count of a range depending on multiple criteria.',
        a: 'Count values depending on multiple criteria.',
        p: [
            { name: 'criteria_range1', detail: 'The range to check against `criterion1`.', example: 'A1:A10' },
            { name: 'criterion1', detail: 'The pattern or test to apply to `criteria_range1`.', example: ' ">20"' },
            { name: 'criteria_range2', detail: 'Additional ranges to check.', example: ' B1:B10' },
        ],
    },
    {
        n: 'PRODUCT',
        t: 0,
        d: 'Returns the result of multiplying a series of numbers together.',
        a: 'Result of multiplying a series of numbers together.',
        p: [
            { name: 'factor1', detail: 'The first number or range to calculate for the product.', example: 'A2:A100' },
            { name: 'factor2', detail: 'More numbers or ranges to calculate for the product.', example: '2' },
        ],
    },
    {
        n: 'HARMEAN',
        t: 1,
        d: 'Calculates the harmonic mean of a dataset.',
        a: 'The harmonic mean of a dataset.',
        p: [
            { name: 'value1', detail: 'The first value or range of the population.', example: '1' },
            { name: 'value2', detail: 'Additional values or ranges to include in the population.', example: '2' },
        ],
    },
    {
        n: 'INTERCEPT',
        t: 1,
        d: 'Calculates the y-value at which the line resulting from linear regression of a dataset will intersect the y-axis (x=0).',
        a: 'Y-intercept of line derived via linear regression.',
        p: [
            {
                name: 'data_y',
                detail: 'The range representing the array or matrix of dependent data.',
                example: 'A2:A100',
            },
            {
                name: 'data_x',
                detail: 'The range representing the array or matrix of independent data.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'LARGE',
        t: 1,
        d: 'Returns the nth largest element from a data set, where n is user-defined.',
        a: 'Nth largest element from a data set.',
        p: [
            { name: 'data', detail: 'Array or range containing the dataset to consider.', example: 'A2:B100' },
            { name: 'n', detail: 'The rank from largest to smallest of the element to return.', example: '4' },
        ],
    },
    {
        n: 'STDEVA',
        t: 1,
        d: 'Calculates the standard deviation based on a sample, setting text to the value `0`.',
        a: 'Standard deviation of sample (text as 0).',
        p: [
            { name: 'value1', detail: 'The first value or range of the sample.', example: '1' },
            { name: 'value2', detail: 'Additional values or ranges to include in the sample.', example: '2' },
        ],
    },
    {
        n: 'STDEVP',
        t: 1,
        d: 'Calculates the standard deviation based on an entire population.',
        a: 'Standard deviation of an entire population.',
        p: [
            { name: 'value1', detail: 'The first value or range of the population.', example: '1' },
            { name: 'value2', detail: 'Additional values or ranges to include in the population.', example: '2' },
        ],
    },
    {
        n: 'GEOMEAN',
        t: 1,
        d: 'Calculates the geometric mean of a dataset.',
        a: 'The geometric mean of a dataset.',
        p: [
            { name: 'value1', detail: 'The first value or range of the population.', example: '1' },
            { name: 'value2', detail: 'Additional values or ranges to include in the population.', example: '2' },
        ],
    },
    {
        n: 'RANK.EQ',
        t: 1,
        d: 'Returns the rank of a specified value in a dataset. If there is more than one entry of the same value in the dataset, the top rank of the entries will be returned.',
        a: 'Top rank of a specified value in a dataset.',
        p: [
            { name: 'value', detail: 'The value whose rank will be determined.', example: 'A10' },
            { name: 'data', detail: 'The array or range containing the dataset to consider.', example: 'A1:A100' },
            {
                name: 'is_ascending',
                detail: 'Whether to consider the values in `data` in descending or ascending order. If omitted, the default is descending (FALSE).',
                example: 'TRUE()',
            },
        ],
    },
    {
        n: 'RANK.AVG',
        t: 1,
        d: 'Returns the rank of a specified value in a dataset. If there is more than one entry of the same value in the dataset, the average rank of the entries will be returned.',
        a: 'Average rank of a specified value in a dataset.',
        p: [
            { name: 'value', detail: 'The value whose rank will be determined.', example: 'A10' },
            { name: 'data', detail: 'The array or range containing the dataset to consider.', example: 'A1:A100' },
            {
                name: 'is_ascending',
                detail: 'Whether to consider the values in `data` in descending or ascending order. If omitted, the default is descending (FALSE).',
                example: 'TRUE()',
            },
        ],
    },
    {
        n: 'FORECAST',
        t: 1,
        d: 'Calculates the expected y-value for a specified x based on a linear regression of a dataset.',
        a: 'Expected y-value based of linear regression.',
        p: [
            { name: 'x', detail: 'The value on the x-axis to forecast.', example: 'A1' },
            {
                name: 'data_y',
                detail: 'The range representing the array or matrix of dependent data.',
                example: 'A2:A100',
            },
            {
                name: 'data_x',
                detail: 'The range representing the array or matrix of independent data.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'TREND',
        t: 1,
        d: 'Fits a straight line, or a plane of several variables, to known data by least squares and returns its values at new x-values.',
        a: 'Values on the line that best fits the data.',
        p: [
            { name: 'known_y', detail: 'The y-values that are known.', example: 'B2:B13' },
            {
                name: 'known_x',
                detail: 'The x-values that are known: of the same shape as `known_y`, or one column per variable. Left out, they are 1, 2, 3 and so on.',
                example: 'A2:A13',
            },
            {
                name: 'new_x',
                detail: 'The x-values to return the line at. Left out, they are `known_x`.',
                example: 'A14:A16',
            },
            {
                name: 'b',
                detail: 'TRUE or left out: the line has an intercept. FALSE: it passes through 0.',
                example: 'TRUE',
            },
        ],
    },
    {
        n: 'MODE.SNGL',
        t: 1,
        d: 'Returns the most commonly occurring value in a dataset.',
        a: 'Most commonly occurring value in a dataset.',
        p: [
            {
                name: 'value1',
                detail: 'The first value or range to consider when calculating mode.',
                example: 'A2:A100',
            },
            {
                name: 'value2',
                detail: 'Additional values or ranges to consider when calculating mode.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'COUNT',
        t: 1,
        d: 'Returns the number of numeric values in a dataset.',
        a: 'The number of numeric values in dataset.',
        p: [
            { name: 'value1', detail: 'The first value or range to consider when counting.', example: 'A2:A100' },
            { name: 'value2', detail: 'Additional values or ranges to consider when counting.', example: 'B2:B100' },
        ],
    },
    {
        n: 'COUNTA',
        t: 1,
        d: 'Returns the number of values in a dataset.',
        a: 'The number of values in a dataset.',
        p: [
            { name: 'value1', detail: 'The first value or range to consider when counting.', example: 'A2:A100' },
            { name: 'value2', detail: 'Additional values or ranges to consider when counting.', example: 'B2:B100' },
        ],
    },
    {
        n: 'AVEDEV',
        t: 1,
        d: "Calculates the average of the magnitudes of deviations of data from a dataset's mean.",
        a: 'Average magnitude of deviations from mean.',
        p: [
            { name: 'value1', detail: 'The first value or range of the sample.', example: '1' },
            { name: 'value2', detail: 'Additional values or ranges to include in the sample.', example: '2' },
        ],
    },
    {
        n: 'AVERAGE',
        t: 1,
        d: 'Returns the numerical average value in a dataset, ignoring text.',
        a: 'Numerical average value in a dataset, ignoring text.',
        p: [
            {
                name: 'value1',
                detail: 'The first value or range to consider when calculating the average value.',
                example: 'A2:A100',
            },
            {
                name: 'value2',
                detail: 'Additional values or ranges to consider when calculating the average value.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'AVERAGEA',
        t: 1,
        d: 'Returns the numerical average value in a dataset.',
        a: 'Numerical average value in a dataset.',
        p: [
            {
                name: 'value1',
                detail: 'The first value or range to consider when calculating the average value.',
                example: 'A2:A100',
            },
            {
                name: 'value2',
                detail: 'Additional values or ranges to consider when calculating the average value.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'CORREL',
        t: 1,
        d: 'Calculates r, the Pearson product-moment correlation coefficient of a dataset.',
        a: 'Pearson Product-Moment Correlation Coefficient.',
        p: [
            {
                name: 'data_y',
                detail: 'The range representing the array or matrix of dependent data.',
                example: 'A2:A100',
            },
            {
                name: 'data_x',
                detail: 'The range representing the array or matrix of independent data.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'COVARIANCE.P',
        t: 1,
        d: 'Calculates the covariance of a dataset.',
        a: 'The covariance of a dataset.',
        p: [
            {
                name: 'data_y',
                detail: 'The range representing the array or matrix of dependent data.',
                example: 'B2:B100',
            },
            {
                name: 'data_x',
                detail: 'The range representing the array or matrix of independent data.',
                example: 'A2:A100',
            },
        ],
    },
    {
        n: 'COVARIANCE.S',
        t: 1,
        d: 'Calculates the sample covariance of a dataset.',
        a: 'The sample covariance of a dataset.',
        p: [
            {
                name: 'data_y',
                detail: 'The range representing the array or matrix of dependent data.',
                example: 'A2:A100',
            },
            {
                name: 'data_x',
                detail: 'The range representing the array or matrix of independent data.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'DEVSQ',
        t: 1,
        d: 'Calculates the sum of squares of deviations based on a sample.',
        a: 'The sum of squares of deviations based on a sample.',
        p: [
            { name: 'value1', detail: 'The first value or range of the sample.', example: '1' },
            { name: 'value2', detail: 'Additional values or ranges to include in the sample.', example: '2' },
        ],
    },
    {
        n: 'AVERAGEIF',
        t: 1,
        d: 'Returns the average of a range depending on criteria.',
        a: 'Average of values depending on criteria.',
        p: [
            { name: 'criteria_range', detail: 'The range to check against `criterion`.', example: 'A1:A10' },
            { name: 'criterion', detail: 'The pattern or test to apply to `criteria_range`.', example: '">20"' },
            {
                name: 'average_range',
                detail: 'The range to average. If not included, `criteria_range` is used for the average instead.',
                example: 'B1:B10',
            },
        ],
    },
    {
        n: 'AVERAGEIFS',
        t: 1,
        d: 'Returns the average of a range depending on multiple criteria.',
        a: 'Average of values depending on multiple criteria.',
        p: [
            { name: 'average_range', detail: 'The range to average.', example: 'A1:A10' },
            { name: 'criteria_range1', detail: 'The range to check against `criterion1`.', example: ' B1:B10' },
            { name: 'criterion1', detail: 'The pattern or test to apply to `criteria_range1`.', example: ' ">20"' },
            { name: 'criteria_range2', detail: 'Additional ranges to check.', example: ' C1:C10' },
        ],
    },
    {
        n: 'PERCENTILE.EXC',
        t: 1,
        d: 'Returns the value at a given percentile of a dataset exclusive of 0 and 1.',
        a: 'Value at a given percentile of a dataset exclusive of 0 and 1.',
        p: [
            { name: 'data', detail: 'The array or range containing the dataset to consider.', example: 'A2:A100' },
            {
                name: 'percentile',
                detail: "The percentile, exclusive of 0 and 1, whose value within 'data' will be calculated and returned.",
                example: '0.25',
            },
        ],
    },
    {
        n: 'PERCENTILE.INC',
        t: 1,
        d: 'Returns the value at a given percentile of a dataset.',
        a: 'Value at a given percentile of a dataset.',
        p: [
            { name: 'data', detail: 'The array or range containing the dataset to consider.', example: 'A2:A100' },
            {
                name: 'percentile',
                detail: 'The percentile whose value within `data` will be calculated and returned.`',
                example: '0.25',
            },
        ],
    },
    {
        n: 'PEARSON',
        t: 1,
        d: 'Calculates r, the Pearson product-moment correlation coefficient of a dataset.',
        a: 'Pearson Product-Moment Correlation Coefficient.',
        p: [
            {
                name: 'data_y',
                detail: 'The range representing the array or matrix of dependent data.',
                example: 'A2:A100',
            },
            {
                name: 'data_x',
                detail: 'The range representing the array or matrix of independent data.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'MINA',
        t: 1,
        d: 'Returns the minimum numeric value in a dataset.',
        a: 'Minimum numeric value in a dataset.',
        p: [
            {
                name: 'value1',
                detail: 'The first value or range to consider when calculating the minimum value.',
                example: 'A2:A100',
            },
            {
                name: 'value2',
                detail: 'Additional values or ranges to consider when calculating the minimum value.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'MIN',
        t: 1,
        d: 'Returns the minimum value in a numeric dataset.',
        a: 'Minimum value in a numeric dataset.',
        p: [
            {
                name: 'value1',
                detail: 'The first value or range to consider when calculating the minimum value.',
                example: 'A2:A100',
            },
            {
                name: 'value2',
                detail: 'Additional values or ranges to consider when calculating the minimum value.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'MINIFS',
        t: 1,
        d: 'Returns the smallest number of a range among the cells that meet multiple criteria.',
        a: 'Minimum of a range depending on multiple criteria.',
        p: [
            { name: 'min_range', detail: 'The range to take the smallest number from.', example: 'A1:A10' },
            {
                name: 'criteria_range1',
                detail: 'The range to check against criterion1, the same size as `min_range`.',
                example: 'B1:B10',
            },
            { name: 'criterion1', detail: 'The pattern or test to apply to criteria_range1.', example: '">20"' },
            {
                name: 'criteria_range2',
                detail: 'Additional ranges to check, each with its criterion.',
                example: 'C1:C10',
            },
        ],
    },
    {
        n: 'MEDIAN',
        t: 1,
        d: 'Returns the median value in a numeric dataset.',
        a: 'Median value in a numeric dataset.',
        p: [
            {
                name: 'value1',
                detail: 'The first value or range to consider when calculating the median value.',
                example: 'A2:A100',
            },
            {
                name: 'value2',
                detail: 'Additional values or ranges to consider when calculating the median value.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'MAXA',
        t: 1,
        d: 'Returns the maximum numeric value in a dataset.',
        a: 'Maximum numeric value in a dataset.',
        p: [
            {
                name: 'value1',
                detail: 'The first value or range to consider when calculating the maximum value.',
                example: 'A2:A100',
            },
            {
                name: 'value2',
                detail: 'Additional values or ranges to consider when calculating the maximum value.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'MAX',
        t: 1,
        d: 'Returns the maximum value in a numeric dataset.',
        a: 'Maximum value in a numeric dataset.',
        p: [
            {
                name: 'value1',
                detail: 'The first value or range to consider when calculating the maximum value.',
                example: 'A2:A100',
            },
            {
                name: 'value2',
                detail: 'Additional values or ranges to consider when calculating the maximum value.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'MAXIFS',
        t: 1,
        d: 'Returns the largest number of a range among the cells that meet multiple criteria.',
        a: 'Maximum of a range depending on multiple criteria.',
        p: [
            { name: 'max_range', detail: 'The range to take the largest number from.', example: 'A1:A10' },
            {
                name: 'criteria_range1',
                detail: 'The range to check against criterion1, the same size as `max_range`.',
                example: 'B1:B10',
            },
            { name: 'criterion1', detail: 'The pattern or test to apply to criteria_range1.', example: '">20"' },
            {
                name: 'criteria_range2',
                detail: 'Additional ranges to check, each with its criterion.',
                example: 'C1:C10',
            },
        ],
    },
    {
        n: 'QUARTILE.EXC',
        t: 1,
        d: 'Returns a value nearest to a specified quartile of a dataset exclusive of 0 and 4.',
        a: 'Value nearest to a specific quartile of a dataset exclusive of 0 and 4.',
        p: [
            { name: 'data', detail: 'The array or range containing the dataset to consider.', example: 'A2:A100' },
            { name: 'quartile_number', detail: 'Which quartile to return.', example: '3' },
        ],
    },
    {
        n: 'QUARTILE.INC',
        t: 1,
        d: 'Returns a value nearest to a specified quartile of a dataset.',
        a: 'Value nearest to a specific quartile of a dataset.',
        p: [
            { name: 'data', detail: 'The array or range containing the dataset to consider.', example: 'A2:A100' },
            { name: 'quartile_number', detail: 'Which quartile value to return.', example: '3' },
        ],
    },
    {
        n: 'RSQ',
        t: 1,
        d: 'Calculates the square of r, the Pearson product-moment correlation coefficient of a dataset.',
        a: 'Square of the correlation coefficient.',
        p: [
            {
                name: 'data_y',
                detail: 'The range representing the array or matrix of dependent data.',
                example: 'A2:A100',
            },
            {
                name: 'data_x',
                detail: 'The range representing the array or matrix of independent data.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'VAR.P',
        t: 1,
        d: 'Calculates the variance based on an entire population.',
        a: 'Variance of entire population.',
        p: [
            { name: 'value1', detail: 'The first value or range of the population.', example: '1' },
            { name: 'value2', detail: 'Additional values or ranges to include in the population.', example: '2' },
        ],
    },
    {
        n: 'VAR.S',
        t: 1,
        d: 'Calculates the variance based on a sample.',
        a: 'Variance.',
        p: [
            { name: 'value1', detail: 'The first value or range of the sample.', example: '1' },
            { name: 'value2', detail: 'Additional values or ranges to include in the sample.', example: '2' },
        ],
    },
    {
        n: 'STDEV.S',
        t: 1,
        d: 'Calculates the standard deviation based on a sample.',
        a: 'Standard deviation of a sample.',
        p: [
            { name: 'value1', detail: 'The first value or range of the sample.', example: '1' },
            { name: 'value2', detail: 'Additional values or ranges to include in the sample.', example: '2' },
        ],
    },
    {
        n: 'STDEV.P',
        t: 1,
        d: 'Calculates the standard deviation based on an entire population.',
        a: 'Standard deviation of a population.',
        p: [
            { name: 'value1', detail: 'The first value or range of the population.', example: '1' },
            { name: 'value2', detail: 'Additional values or ranges to include in the population.', example: '2' },
        ],
    },
    {
        n: 'NORM.DIST',
        t: 1,
        d: 'Returns the normal distribution for a given mean and standard deviation, as the cumulative distribution or the probability density.',
        a: 'Normal distribution.',
        p: [
            { name: 'x', detail: 'The value to evaluate the distribution at.', example: '42' },
            { name: 'mean', detail: 'The mean of the distribution.', example: '40' },
            {
                name: 'standard_deviation',
                detail: 'The standard deviation of the distribution. Must be greater than 0, or the result is #NUM!.',
                example: '1.5',
            },
            {
                name: 'cumulative',
                detail: '`TRUE` returns the cumulative distribution (the area up to `x`). `FALSE` returns the probability density at `x`.',
                example: 'TRUE',
            },
        ],
    },
    {
        n: 'NORMDIST',
        t: 1,
        d: 'Returns the normal distribution for a given mean and standard deviation, as the cumulative distribution or the probability density.',
        a: 'Normal distribution.',
        p: [
            { name: 'x', detail: 'The value to evaluate the distribution at.', example: '42' },
            { name: 'mean', detail: 'The mean of the distribution.', example: '40' },
            {
                name: 'standard_deviation',
                detail: 'The standard deviation of the distribution. Must be greater than 0, or the result is #NUM!.',
                example: '1.5',
            },
            {
                name: 'cumulative',
                detail: '`TRUE` returns the cumulative distribution (the area up to `x`). `FALSE` returns the probability density at `x`.',
                example: 'TRUE',
            },
        ],
    },
    {
        n: 'NORM.S.DIST',
        t: 1,
        d: 'Returns the standard normal distribution (mean 0, standard deviation 1), as the cumulative distribution or the probability density.',
        a: 'Standard normal distribution.',
        p: [
            { name: 'z', detail: 'The value to evaluate the standard normal distribution at.', example: '1.33' },
            {
                name: 'cumulative',
                detail: '`TRUE` returns the cumulative distribution (the area up to `x`). `FALSE` returns the probability density at `x`.',
                example: 'TRUE',
            },
        ],
    },
    {
        n: 'NORMSDIST',
        t: 1,
        d: 'Returns the cumulative standard normal distribution (mean 0, standard deviation 1): the area under the curve up to `z`.',
        a: 'Cumulative standard normal distribution.',
        p: [{ name: 'z', detail: 'The value to evaluate the standard normal distribution at.', example: '1.33' }],
    },
    {
        n: 'NORM.INV',
        t: 1,
        d: 'Returns the value at which the cumulative normal distribution with a given mean and standard deviation reaches a given probability.',
        a: 'Inverse of the normal distribution.',
        p: [
            {
                name: 'probability',
                detail: 'A probability greater than 0 and less than 1. Anything else gives #NUM!.',
                example: '0.908789',
            },
            { name: 'mean', detail: 'The mean of the distribution.', example: '40' },
            {
                name: 'standard_deviation',
                detail: 'The standard deviation of the distribution. Must be greater than 0, or the result is #NUM!.',
                example: '1.5',
            },
        ],
    },
    {
        n: 'NORMINV',
        t: 1,
        d: 'Returns the value at which the cumulative normal distribution with a given mean and standard deviation reaches a given probability.',
        a: 'Inverse of the normal distribution.',
        p: [
            {
                name: 'probability',
                detail: 'A probability greater than 0 and less than 1. Anything else gives #NUM!.',
                example: '0.908789',
            },
            { name: 'mean', detail: 'The mean of the distribution.', example: '40' },
            {
                name: 'standard_deviation',
                detail: 'The standard deviation of the distribution. Must be greater than 0, or the result is #NUM!.',
                example: '1.5',
            },
        ],
    },
    {
        n: 'NORM.S.INV',
        t: 1,
        d: 'Returns the value at which the cumulative standard normal distribution (mean 0, standard deviation 1) reaches a given probability.',
        a: 'Inverse of the standard normal distribution.',
        p: [
            {
                name: 'probability',
                detail: 'A probability greater than 0 and less than 1. Anything else gives #NUM!.',
                example: '0.908789',
            },
        ],
    },
    {
        n: 'NORMSINV',
        t: 1,
        d: 'Returns the value at which the cumulative standard normal distribution (mean 0, standard deviation 1) reaches a given probability.',
        a: 'Inverse of the standard normal distribution.',
        p: [
            {
                name: 'probability',
                detail: 'A probability greater than 0 and less than 1. Anything else gives #NUM!.',
                example: '0.908789',
            },
        ],
    },
    {
        n: 'VARA',
        t: 1,
        d: 'Calculates the variance based on a sample, setting text to the value `0`.',
        a: 'Variance of sample (text as 0).',
        p: [
            { name: 'value1', detail: 'The first value or range of the sample.', example: '1' },
            { name: 'value2', detail: 'Additional values or ranges to include in the sample.', example: '2' },
        ],
    },
    {
        n: 'VARPA',
        t: 1,
        d: 'Calculates the variance based on an entire population, setting text to the value `0`.',
        a: 'Variance of entire population (text as 0).',
        p: [
            { name: 'value1', detail: 'The first value or range of the population.', example: '1' },
            { name: 'value2', detail: 'Additional values or ranges to include in the population.', example: '2' },
        ],
    },
    {
        n: 'STEYX',
        t: 1,
        d: 'Calculates the standard error of the predicted y-value for each x in the regression of a dataset.',
        a: 'Standard error of predicted y-values in regression.',
        p: [
            {
                name: 'data_y',
                detail: 'The range representing the array or matrix of dependent data.',
                example: 'A2:A100',
            },
            {
                name: 'data_x',
                detail: 'The range representing the array or matrix of independent data.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'SMALL',
        t: 1,
        d: 'Returns the nth smallest element from a data set, where n is user-defined.',
        a: 'Nth smallest element in a data set.',
        p: [
            { name: 'data', detail: 'The array or range containing the dataset to consider.', example: 'A2:B100' },
            { name: 'n', detail: 'The rank from smallest to largest of the element to return.', example: '4' },
        ],
    },
    {
        n: 'SLOPE',
        t: 1,
        d: 'Calculates the slope of the line resulting from linear regression of a dataset.',
        a: 'Slope of line from linear regression of data.',
        p: [
            {
                name: 'data_y',
                detail: 'The range representing the array or matrix of dependent data.',
                example: 'A2:A100',
            },
            {
                name: 'data_x',
                detail: 'The range representing the array or matrix of independent data.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'VLOOKUP',
        t: 2,
        d: 'Vertical lookup. Searches down the first column of a range for a key and returns the value of a specified cell in the row found.',
        a: 'Vertical lookup.',
        p: [
            {
                name: 'search_key',
                detail: 'The value to search for. For example, `42`, `"Cats"`, or `I24`.',
                example: '10003',
            },
            {
                name: 'range',
                detail: 'The range to consider for the search. The first column in the range is searched for the key specified in `search_key`.',
                example: 'A2:B26',
            },
            {
                name: 'index',
                detail: 'The column index of the value to be returned, where the first column in `range` is numbered 1.',
                example: '2',
            },
            {
                name: 'is_sorted',
                detail: 'Indicates whether the column to be searched (the first column of the specified range) is sorted, in which case the closest match for `search_key` will be returned.',
                example: 'FALSE()',
            },
        ],
    },
    {
        n: 'HLOOKUP',
        t: 2,
        d: 'Horizontal lookup. Searches across the first row of a range for a key and returns the value of a specified cell in the column found.',
        a: 'Horizontal lookup',
        p: [
            {
                name: 'search_key',
                detail: 'The value to search for. For example, `42`, `"Cats"`, or `I24`.',
                example: '10003',
            },
            {
                name: 'range',
                detail: 'The range to consider for the search. The first row in the range is searched for the key specified in `search_key`.',
                example: 'A2:Z6',
            },
            {
                name: 'index',
                detail: 'The row index of the value to be returned, where the first row in `range` is numbered 1.',
                example: '2',
            },
            {
                name: 'is_sorted',
                detail: 'Indicates whether the row to be searched (the first row of the specified range) is sorted.',
                example: 'FALSE()',
            },
        ],
    },
    {
        n: 'LOOKUP',
        t: 2,
        d: 'Looks through a sorted row or column for a key and returns the value of the cell in a result range located in the same position as the search row or column.',
        a: 'Look up a value.',
        p: [
            {
                name: 'search_key',
                detail: 'The value to search for in the row or column. For example, `42`, `"Cats"`, or `I24`.',
                example: '10003',
            },
            {
                name: 'search_range|search_result_array',
                detail: 'One method of using this function is to provide a single sorted row or column `search_range` to look through for the `search_key` with a second argument `result_range`. The other way is to combine these two arguments into one `search_result_array` where the first row or column is searched and a value is returned from the last row or column in the array. If `search_key` is not found, a non-exact match may be returned.',
                example: 'A1:A100',
            },
            {
                name: 'result_range',
                detail: 'The range from which to return a result. The value returned corresponds to the location where `search_key` is found in `search_range`. This range must be only a single row or column and should not be used if using the `search_result_array` method.',
                example: 'B1:B100',
            },
        ],
    },
    {
        n: 'ROWS',
        t: 2,
        d: 'Returns the number of rows in a specified array or range.',
        a: 'Number of rows in a specified array or range.',
        p: [{ name: 'range', detail: 'The range whose row count will be returned.', example: 'A9:A62' }],
    },
    {
        n: 'COLUMNS',
        t: 2,
        d: 'Returns the number of columns in a specified array or range.',
        a: 'Number of columns in a specified array or range.',
        p: [{ name: 'range', detail: 'The range whose column count will be returned.', example: 'A9:W62' }],
    },
    {
        n: 'MATCH',
        t: 2,
        d: 'Returns the relative position of an item in a range that matches a specified value.',
        a: 'Position of item in range that matches value.',
        p: [
            {
                name: 'search_key',
                detail: 'The value to search for. For example, `42`, `"Cats"`, or `I24`.',
                example: '"Sunday"',
            },
            { name: 'range', detail: 'The one-dimensional array to be searched.', example: 'A2:A9' },
            {
                name: 'search_type',
                detail: 'The search method. `1` (default) finds the largest value less than or equal to `search_key` when `range` is sorted in ascending order. `0` finds the exact value when `range` is unsorted. `-1` finds the smallest value greater than or equal to `search_key` when `range` is sorted in descending order.',
                example: '0',
            },
        ],
    },
    {
        n: 'XLOOKUP',
        t: 2,
        d: 'Searches a range or array for a match and returns the corresponding item from a second range or array.',
        a: 'Lookup in a range, returning from another.',
        p: [
            {
                name: 'search_key',
                detail: 'The value to search for. For example, `42`, `"Cats"`, or `I24`.',
                example: '"Sunday"',
            },
            { name: 'lookup_range', detail: 'The one-row or one-column range to search.', example: 'A2:A9' },
            { name: 'result_range', detail: 'The range to return from, as long as `lookup_range`.', example: 'B2:B9' },
            {
                name: 'if_not_found',
                detail: 'The value to return when there is no match. Without it, no match is `#N/A`.',
                example: '"Not found"',
            },
            {
                name: 'match_mode',
                detail: '`0` (default) finds an exact match. `-1` takes the next smaller item when there is none, `1` the next larger. `2` matches `*`, `?` and `~` as wildcards.',
                example: '0',
            },
            {
                name: 'search_mode',
                detail: '`1` (default) searches first to last, `-1` last to first. `2` is a binary search of data sorted ascending, `-2` of data sorted descending.',
                example: '1',
            },
        ],
    },
    {
        n: 'XMATCH',
        t: 2,
        d: 'Returns the relative position of an item in a range or array.',
        a: 'Position of item in range.',
        p: [
            {
                name: 'search_key',
                detail: 'The value to search for. For example, `42`, `"Cats"`, or `I24`.',
                example: '"Sunday"',
            },
            { name: 'lookup_range', detail: 'The one-row or one-column range to search.', example: 'A2:A9' },
            {
                name: 'match_mode',
                detail: '`0` (default) finds an exact match. `-1` takes the next smaller item when there is none, `1` the next larger. `2` matches `*`, `?` and `~` as wildcards.',
                example: '0',
            },
            {
                name: 'search_mode',
                detail: '`1` (default) searches first to last, `-1` last to first. `2` is a binary search of data sorted ascending, `-2` of data sorted descending.',
                example: '1',
            },
        ],
    },
    {
        n: 'INDEX',
        t: 2,
        d: 'Returns the content of a cell, specified by row and column offset.',
        a: 'Content of cell specified by row and column offset.',
        p: [
            { name: 'reference', detail: 'The array of cells to be offset into.', example: 'A1:C20' },
            { name: 'row', detail: 'The number of offset rows.', example: '5' },
            { name: 'column', detail: 'The number of offset columns.', example: '1' },
        ],
    },
    {
        n: 'CHOOSE',
        t: 2,
        d: 'Returns an element from a list of choices based on index.',
        a: 'An element from a list of choices based on index.',
        p: [
            { name: 'index', detail: 'Which choice (of the up to 30 provided) to return.', example: '2' },
            {
                name: 'choice1',
                detail: 'A potential value to return. Required. May be a reference to a cell or an individual value.',
                example: '"A"',
            },
            { name: 'choice2', detail: 'Additional values among which to choose.', example: '"B"' },
        ],
    },
    {
        n: 'CHOOSECOLS',
        t: 2,
        d: 'Returns the columns you pick from a range or array, in the order you give them.',
        a: 'The chosen columns of a range or array.',
        p: [
            { name: 'array', detail: 'The range or array to take columns from.', example: 'A1:D5' },
            {
                name: 'column_num1',
                detail: 'The number of the first column to return. Counts from 1, or from the end when negative, so `-1` is the last. `0` or a number beyond the columns gives #VALUE!.',
                example: '2',
            },
            { name: 'column_num2', detail: 'Further column numbers to return.', example: '-1' },
        ],
    },
    {
        n: 'CHOOSEROWS',
        t: 2,
        d: 'Returns the rows you pick from a range or array, in the order you give them.',
        a: 'The chosen rows of a range or array.',
        p: [
            { name: 'array', detail: 'The range or array to take rows from.', example: 'A1:D5' },
            {
                name: 'row_num1',
                detail: 'The number of the first row to return. Counts from 1, or from the end when negative, so `-1` is the last. `0` or a number beyond the rows gives #VALUE!.',
                example: '2',
            },
            { name: 'row_num2', detail: 'Further row numbers to return.', example: '-1' },
        ],
    },
    {
        n: 'FILTER',
        t: 2,
        d: 'Returns the rows of a range or array that meet a condition, or its columns when the condition is a row. With none kept it returns `if_empty`, or #CALC! when that is left out.',
        a: 'The rows or columns of a range that meet a condition.',
        p: [
            { name: 'array', detail: 'The range or array to filter.', example: 'A2:C20' },
            {
                name: 'include',
                detail: 'A column as high as `array`, or a row as wide, of TRUE and FALSE: the rows or columns to keep. A number other than 0 is TRUE.',
                example: 'C2:C20>100',
            },
            { name: 'if_empty', detail: 'What to return when nothing is kept.', example: '"None"' },
        ],
    },
    {
        n: 'TIME',
        t: 6,
        d: 'Converts a provided hour, minute, and second into a time.',
        a: 'Converts hour/minute/second into a time.',
        p: [
            { name: 'hour', detail: 'The hour component of the time.', example: '11' },
            { name: 'minute', detail: 'The minute component of the time.', example: '40' },
            { name: 'second', detail: 'The second component of the time.', example: '59' },
        ],
    },
    {
        n: 'TIMEVALUE',
        t: 6,
        d: 'Returns the fraction of a 24-hour day the time represents.',
        a: 'Converts a time string into its serial number representation.',
        p: [{ name: 'time_string', detail: 'The string that holds the time representation.', example: '"2:15 PM"' }],
    },
    {
        n: 'EOMONTH',
        t: 6,
        d: 'Returns a date on the last day of a month that falls a specified number of months before or after another date.',
        a: 'Last day of a month before or after a date.',
        p: [
            { name: 'start_date', detail: 'The date from which to calculate the result.', example: 'DATE(1969' },
            {
                name: 'months',
                detail: "The number of months before (negative) or after (positive) 'start_date' to consider.",
                example: '7',
            },
        ],
    },
    {
        n: 'EDATE',
        t: 6,
        d: 'Returns a date a specified number of months before or after another date.',
        a: 'Date a number of months before/after another date.',
        p: [
            { name: 'start_date', detail: 'The date from which to calculate the result.', example: 'DATE(1969' },
            {
                name: 'months',
                detail: "The number of months before (negative) or after (positive) 'start_date' to calculate.",
                example: '7',
            },
        ],
    },
    {
        n: 'SECOND',
        t: 6,
        d: 'Returns the second component of a specific time, in numeric format.',
        a: 'Second component of a specific time.',
        p: [{ name: 'time', detail: 'The time from which to calculate the second component', example: 'TIME(11' }],
    },
    {
        n: 'MINUTE',
        t: 6,
        d: 'Returns the minute component of a specific time, in numeric format.',
        a: 'Minute component of a specific time.',
        p: [{ name: 'time', detail: 'The time from which to calculate the minute component.', example: 'TIME(11' }],
    },
    {
        n: 'HOUR',
        t: 6,
        d: 'Returns the hour component of a specific time, in numeric format.',
        a: 'Hour component of a specific time.',
        p: [{ name: 'time', detail: 'The time from which to calculate the hour component.', example: 'TIME(11' }],
    },
    {
        n: 'NOW',
        t: 6,
        d: 'Returns the current date and time as a date value.',
        a: 'Current date and time as a date value.',
        p: [],
    },
    {
        n: 'NETWORKDAYS',
        t: 6,
        d: 'Returns the number of net working days between two provided days.',
        a: 'Net working days between two provided days.',
        p: [
            {
                name: 'start_date',
                detail: 'The start date of the period from which to calculate the number of net working days.',
                example: 'DATE(1969',
            },
            {
                name: 'end_date',
                detail: 'The end date of the period from which to calculate the number of net working days.',
                example: '7',
            },
            {
                name: 'holidays',
                detail: 'A range or array constant containing the date serial numbers to consider holidays.',
                example: '16)',
            },
        ],
    },
    {
        n: 'NETWORKDAYS.INTL',
        t: 6,
        d: 'Returns the number of net working days between two provided days excluding specified weekend days and holidays.',
        a: 'Net working days between two dates (specifying weekends).',
        p: [
            {
                name: 'start_date',
                detail: 'The start date of the period from which to calculate the number of net working days.',
                example: 'DATE(1969',
            },
            {
                name: 'end_date',
                detail: 'The end date of the period from which to calculate the number of net working days.',
                example: '7',
            },
            {
                name: 'weekend',
                detail: 'A number or string representing which days of the week are considered weekends.',
                example: '16)',
            },
            {
                name: 'holidays',
                detail: 'A range or array constant containing the dates to consider as holidays.',
                example: 'DATE(1969',
            },
        ],
    },
    {
        n: 'ISOWEEKNUM',
        t: 6,
        d: 'Returns a number representing the ISO week of the year where the provided date falls.',
        a: 'ISO week number of the year.',
        p: [
            {
                name: 'date',
                detail: 'The date for which to determine the ISO week number. Must be a reference to a cell containing a date, a function returning a date type, or a number.',
                example: 'DATE(1969',
            },
        ],
    },
    {
        n: 'WEEKNUM',
        t: 6,
        d: 'Returns a number representing the week of the year where the provided date falls.',
        a: 'Week number of the year.',
        p: [
            {
                name: 'date',
                detail: 'The date for which to determine the week number. Must be a reference to a cell containing a date, a function returning a date type, or a number.',
                example: 'DATE(1969',
            },
            { name: 'type', detail: 'A number representing the day that a week starts on. Sunday = 1.', example: '7' },
        ],
    },
    {
        n: 'WEEKDAY',
        t: 6,
        d: 'Returns a number representing the day of the week of the date provided.',
        a: 'Day of the week of the date provided (as number).',
        p: [
            {
                name: 'date',
                detail: 'The date for which to determine the day of the week. Must be a reference to a cell containing a date, a function returning a date type, or a number.',
                example: 'DATE(1969',
            },
            {
                name: 'type',
                detail: 'A number indicating which numbering system to use to represent weekdays. By default, counts starting with Sunday = 1.',
                example: '7',
            },
        ],
    },
    {
        n: 'DAY',
        t: 6,
        d: 'Returns the day of the month that a specific date falls on, in numeric format.',
        a: 'Day of the month that a specific date falls on.',
        p: [{ name: 'date', detail: 'The date from which to extract the day.', example: 'DATE(1969' }],
    },
    {
        n: 'DAYS',
        t: 6,
        d: 'Returns the number of days between two dates.',
        a: 'Number of days between two dates.',
        p: [
            { name: 'end_date', detail: 'The end of the date range.', example: '2011-3-15' },
            { name: 'start_date', detail: 'The start of the date range.', example: '2011-2-1' },
        ],
    },
    {
        n: 'DAYS360',
        t: 6,
        d: 'Returns the difference between two days based on the 360 day year used in some financial interest calculations.',
        a: 'Days between two dates on a 360-day year.',
        p: [
            {
                name: 'start_date',
                detail: 'The start date to consider in the calculation. Must be a reference to a cell containing a date, a function returning a date type, or a number.',
                example: 'DATE(1969',
            },
            {
                name: 'end_date',
                detail: 'The end date to consider in the calculation. Must be a reference to a cell containing a date, a function returning a date type, or a number.',
                example: '7',
            },
            { name: 'method', detail: 'An indicator of what day count method to use.', example: 'FALSE()' },
        ],
    },
    {
        n: 'DATE',
        t: 6,
        d: 'Converts a provided year, month, and day into a date.',
        a: 'Converts year/month/day into a date.',
        p: [
            { name: 'year', detail: 'The year component of the date.', example: '1969' },
            { name: 'month', detail: 'The month component of the date.', example: '7' },
            { name: 'day', detail: 'The day component of the date.', example: '20' },
        ],
    },
    {
        n: 'DATEVALUE',
        t: 6,
        d: 'Converts a provided date string in a known format to a date value.',
        a: 'Converts a date string to a date value.',
        p: [{ name: 'date_string', detail: 'The string representing the date.', example: '"1969-7-20"' }],
    },
    {
        n: 'DATEDIF',
        t: 6,
        d: 'Calculates the number of days, months, or years between two dates.',
        a: 'Date Difference.',
        p: [
            {
                name: 'start_date',
                detail: 'The start date to consider in the calculation. Must be a reference to a cell containing a date, a function returning a date type, or a number.',
                example: 'DATE(1969',
            },
            {
                name: 'end_date',
                detail: 'The end date to consider in the calculation. Must be a reference to a cell containing a date, a function returning a date type, or a number.',
                example: '7',
            },
            {
                name: 'unit',
                detail: 'A string abbreviation for unit of time. For example, "M" for month. Accepted values are "Y","M","D","MD","YM","YD".',
                example: '16)',
            },
        ],
    },
    {
        n: 'WORKDAY',
        t: 6,
        d: 'Calculates the date after a number of working days from a specified start date.',
        a: 'Number of working days from start date.',
        p: [
            { name: 'start_date', detail: 'The date from which to begin counting.', example: 'DATE(1969' },
            {
                name: 'num_days',
                detail: 'The number of working days to advance from `start_date`. If negative, counts backwards.',
                example: '7',
            },
            {
                name: 'holidays',
                detail: 'A range or array constant containing the dates to consider holidays.',
                example: '16)',
            },
        ],
    },
    {
        n: 'WORKDAY.INTL',
        t: 6,
        d: 'Calculates the date after a specified number of workdays excluding specified weekend days and holidays.',
        a: 'Date after a number of workdays (specifying weekends).',
        p: [
            { name: 'start_date', detail: 'The date from which to begin counting.', example: 'DATE(1969' },
            {
                name: 'num_days',
                detail: 'The number of working days to advance from `start_date`. If negative, counts backwards.',
                example: '7',
            },
            {
                name: 'weekend',
                detail: 'A number or string representing which days of the week are considered weekends.',
                example: '16)',
            },
            {
                name: 'holidays',
                detail: 'A range or array constant containing the dates to consider holidays.',
                example: 'DATE(1969',
            },
        ],
    },
    {
        n: 'YEAR',
        t: 6,
        d: 'Returns the year specified by a given date.',
        a: 'Year specified by a given date.',
        p: [{ name: 'date', detail: 'The date from which to extract the year.', example: 'DATE(1969' }],
    },
    {
        n: 'YEARFRAC',
        t: 6,
        d: 'Returns the number of years, including fractional years, between two dates using a specified day count convention.',
        a: 'Exact number of years between two dates.',
        p: [
            {
                name: 'start_date',
                detail: 'The start date to consider in the calculation. Must be a reference to a cell containing a date, a function returning a date type, or a number.',
                example: 'DATE(1969',
            },
            {
                name: 'end_date',
                detail: 'The end date to consider in the calculation. Must be a reference to a cell containing a date, a function returning a date type, or a number.',
                example: '7',
            },
            { name: 'day_count_convention', detail: 'An indicator of what day count method to use.', example: '16)' },
        ],
    },
    {
        n: 'TODAY',
        t: 6,
        d: 'Returns the current date as a date value.',
        a: 'Current date as a date value.',
        p: [],
    },
    {
        n: 'MONTH',
        t: 6,
        d: 'Returns the month of the year a specific date falls in, in numeric format.',
        a: 'Month of the year a specific date falls in.',
        p: [{ name: 'date', detail: 'The date from which to extract the month.', example: 'DATE(1969' }],
    },
    {
        n: 'NOT',
        t: 10,
        d: 'Returns the opposite of a logical value - `NOT(TRUE)` returns `FALSE`; `NOT(FALSE)` returns `TRUE`.',
        a: 'Returns opposite of provided logical value.',
        p: [
            {
                name: 'logical_expression',
                detail: 'An expression or reference to a cell holding an expression that represents some logical value.',
                example: 'A2',
            },
        ],
    },
    {
        n: 'TRUE',
        t: 10,
        d: 'Returns the logical value `TRUE`.',
        a: 'Logical value `true`.',
        p: [],
    },
    {
        n: 'FALSE',
        t: 10,
        d: 'Returns the logical value `FALSE`.',
        a: 'Logical value `false`.',
        p: [],
    },
    {
        n: 'AND',
        t: 10,
        d: 'Returns true if all of the provided arguments are logically true, and false if any of the provided arguments are logically false.',
        a: 'Logical `and` operator.',
        p: [
            {
                name: 'logical_expression1',
                detail: 'An expression or reference to a cell containing an expression that represents some logical value, i.e. `TRUE` or `FALSE`, or an expression that can be coerced to a logical value.',
                example: 'A2 = "foo"',
            },
            {
                name: 'logical_expression2',
                detail: 'More expressions that represent logical values.',
                example: 'A3 = "bar"',
            },
        ],
    },
    {
        n: 'IFERROR',
        t: 10,
        d: 'Returns the first argument if it is not an error value, otherwise returns the second argument if present, or a blank if the second argument is absent.',
        a: 'Value if it is not an error, otherwise 2nd argument.',
        p: [
            { name: 'value', detail: 'The value to return if `value` itself is not an error.', example: 'A1' },
            {
                name: 'value_if_error',
                detail: 'The value the function returns if `value` is an error.',
                example: '"Error in cell A1"',
            },
        ],
    },
    {
        n: 'IF',
        t: 10,
        d: 'Returns one value if a logical expression is `TRUE` and another if it is `FALSE`.',
        a: 'Returns value depending on logical expression.',
        p: [
            {
                name: 'logical_expression',
                detail: 'An expression or reference to a cell containing an expression that represents some logical value, i.e. `TRUE` or `FALSE`.',
                example: 'A2 = "foo"',
            },
            {
                name: 'value_if_true',
                detail: 'The value the function returns if `logical_expression` is `TRUE`.',
                example: '"A2 is foo"',
            },
            {
                name: 'value_if_false',
                detail: 'The value the function returns if `logical_expression` is `FALSE`.',
                example: '"A2 was false"',
            },
        ],
    },
    {
        n: 'OR',
        t: 10,
        d: 'Returns true if any of the provided arguments are logically true, and false if all of the provided arguments are logically false.',
        a: 'Logical `or` operator.',
        p: [
            {
                name: 'logical_expression1',
                detail: 'An expression or reference to a cell containing an expression that represents some logical value, i.e. `TRUE` or `FALSE`, or an expression that can be coerced to a logical value.',
                example: 'A2 = "foo"',
            },
            {
                name: 'logical_expression2',
                detail: 'More expressions that evaluate to logical values.',
                example: ' A3 = "bar"',
            },
        ],
    },
    {
        n: 'CONCAT',
        t: 11,
        d: 'Returns the concatenation of two values. Equivalent to the `&` operator.',
        a: 'Concatenation of two values',
        p: [
            { name: 'value1', detail: 'The value to which `value2` will be appended.', example: '"de"' },
            { name: 'value2', detail: 'The value to append to `value1`.', example: '"mystify"' },
        ],
    },
    {
        n: 'CONCATENATE',
        t: 12,
        d: 'Appends strings to one another.',
        a: 'Appends strings to one another.',
        p: [
            { name: 'string1', detail: 'The initial string.', example: '"Super"' },
            { name: 'string2', detail: 'More strings to append in sequence.', example: '"calla"' },
        ],
    },
    {
        n: 'CODE',
        t: 12,
        d: 'Returns the numeric Unicode map value of the first character in the string provided.',
        a: 'Numeric unicode map value of character.',
        p: [
            {
                name: 'string',
                detail: "The string whose first character's Unicode map value will be returned.",
                example: '"a"',
            },
        ],
    },
    {
        n: 'CHAR',
        t: 12,
        d: 'Convert a number into a character according to the current Unicode table.',
        a: 'Gets character associated with number.',
        p: [
            {
                name: 'table_number',
                detail: 'The number of the character to look up from the current Unicode table in decimal format.',
                example: '97',
            },
        ],
    },
    {
        n: 'T',
        t: 12,
        d: 'Returns string arguments as text, or the empty string if the value is not text.',
        a: 'String arguments as text.',
        p: [{ name: 'value', detail: 'The argument to be converted to text.', example: 'A2' }],
    },
    {
        n: 'FIND',
        t: 12,
        d: 'Returns the position at which a string is first found within text where the capitalization of letters matters. Returns `#VALUE!` if the string is not found.',
        a: 'First position of string found in text, case-sensitive.',
        p: [
            { name: 'search_for', detail: 'The string to look for within `text_to_search`.', example: '"n"' },
            {
                name: 'text_to_search',
                detail: 'The text to search for the first occurrence of `search_for`.',
                example: 'A2',
            },
            {
                name: 'starting_at',
                detail: 'The character within `text_to_search` at which to start the search.',
                example: '14',
            },
        ],
    },
    {
        n: 'TEXTJOIN',
        t: 12,
        d: 'Joins the text of values and ranges, with a delimiter between each item and, if asked, without the empty ones.',
        a: 'Join text with a delimiter.',
        p: [
            {
                name: 'delimiter',
                detail: 'The text to place between the items. A range gives several, used in turn.',
                example: '", "',
            },
            {
                name: 'ignore_empty',
                detail: '`TRUE` skips empty cells and empty text, `FALSE` joins them too.',
                example: 'TRUE',
            },
            { name: 'text1', detail: 'The value or range to join. A range is read row by row.', example: 'A2:A9' },
            { name: 'text2', detail: 'More values or ranges to join.', example: 'B2:B9' },
        ],
    },
    {
        n: 'LEFT',
        t: 12,
        d: 'Returns a substring from the beginning of a specified string.',
        a: 'Substring from beginning of specified string.',
        p: [
            { name: 'string', detail: 'The string from which the left portion will be returned.', example: 'A2' },
            {
                name: 'number_of_characters',
                detail: 'The number of characters to return from the left side of `string`.',
                example: '2',
            },
        ],
    },
    {
        n: 'RIGHT',
        t: 12,
        d: 'Returns a substring from the end of a specified string.',
        a: 'A substring from the end of a specified string.',
        p: [
            { name: 'string', detail: 'The string from which the right portion will be returned.', example: 'A2' },
            {
                name: 'number_of_characters',
                detail: 'The number of characters to return from the right side of `string`.',
                example: '2',
            },
        ],
    },
    {
        n: 'MID',
        t: 12,
        d: 'Returns a segment of a string.',
        a: 'A segment of a string.',
        p: [
            { name: 'string', detail: 'The string to extract a segment from.', example: '"get this"' },
            {
                name: 'starting_at',
                detail: 'The index from the left of `string` from which to begin extracting. The first character in `string` has the index 1.',
                example: '5',
            },
            { name: 'extract_length', detail: 'The length of the segment to extract.', example: '4' },
        ],
    },
    {
        n: 'LEN',
        t: 12,
        d: 'Returns the length of a string.',
        a: 'Length of a string.',
        p: [{ name: 'text', detail: 'The string whose length will be returned.', example: 'A2' }],
    },
    {
        n: 'LOWER',
        t: 12,
        d: 'Converts a specified string to lowercase.',
        a: 'Converts a specified string to lowercase.',
        p: [{ name: 'text', detail: 'The string to convert to lowercase.', example: '"LOREM IPSUM"' }],
    },
    {
        n: 'UPPER',
        t: 12,
        d: 'Converts a specified string to uppercase.',
        a: 'Converts a specified string to uppercase.',
        p: [{ name: 'text', detail: 'The string to convert to uppercase.', example: '"lorem ipsum"' }],
    },
    {
        n: 'EXACT',
        t: 12,
        d: 'Tests whether two strings are identical.',
        a: 'Tests whether two strings are identical.',
        p: [
            { name: 'string1', detail: 'The first string to compare', example: 'A1' },
            { name: 'string2', detail: 'The second string to compare', example: 'A2' },
        ],
    },
    {
        n: 'REPLACE',
        t: 12,
        d: 'Replaces part of a text string with a different text string.',
        a: 'Replaces part of a text string with different text.',
        p: [
            { name: 'text', detail: 'The text, a part of which will be replaced.', example: '"Spreadsheets"' },
            {
                name: 'position',
                detail: 'The position where the replacement will begin (starting from 1).',
                example: '1',
            },
            { name: 'length', detail: 'The number of characters in the text to be replaced.', example: '6' },
            { name: 'new_text', detail: 'The text which will be inserted into the original text.', example: '"Bed"' },
        ],
    },
    {
        n: 'REPT',
        t: 12,
        d: 'Returns specified text repeated a number of times.',
        a: 'Specified text repeated a number of times.',
        p: [
            { name: 'text_to_repeat', detail: 'The character or string to repeat.', example: '"ha"' },
            {
                name: 'number_of_repetitions',
                detail: 'The number of times `text_to_repeat` should appear in the value returned.',
                example: '4',
            },
        ],
    },
    {
        n: 'SEARCH',
        t: 12,
        d: 'Returns the position at which a string is first found within text and ignores capitalization of letters. Returns `#VALUE!` if the string is not found.',
        a: 'First position of string found in text, ignoring case.',
        p: [
            { name: 'search_for', detail: 'The string to look for within `text_to_search`.', example: '"n"' },
            {
                name: 'text_to_search',
                detail: 'The text to search for the first occurrence of `search_for`.',
                example: 'A2',
            },
            {
                name: 'starting_at',
                detail: 'The character within `text_to_search` at which to start the search.',
                example: '14',
            },
        ],
    },
    {
        n: 'SUBSTITUTE',
        t: 12,
        d: 'Replaces existing text with new text in a string.',
        a: 'Replaces existing text with new text in a string.',
        p: [
            {
                name: 'text_to_search',
                detail: 'The text within which to search and replace.',
                example: '"search for it"',
            },
            {
                name: 'search_for',
                detail: 'The string to search for within `text_to_search`.',
                example: '"search for"',
            },
            { name: 'replace_with', detail: 'The string that will replace `search_for`.', example: '"Google"' },
            {
                name: 'occurrence_number',
                detail: 'The instance of `search_for` within `text_to_search` to replace with `replace_with`. By default, all occurrences of `search_for` are replaced; however, if `occurrence_number` is specified, only the indicated instance of `search_for` is replaced.',
                example: '3',
            },
        ],
    },
    {
        n: 'CLEAN',
        t: 12,
        d: 'Returns the text with the non-printable ASCII characters removed.',
        a: 'Removes non-printable characters from a piece of text.',
        p: [
            {
                name: 'text',
                detail: 'The text whose non-printable characters are to be removed.',
                example: '"AF"&CHAR(31)',
            },
        ],
    },
    {
        n: 'TEXT',
        t: 12,
        d: 'Converts a number into text according to a specified format.',
        a: 'Formats a number into text.',
        p: [
            { name: 'number', detail: 'The number, date, or time to format.', example: '1.23' },
            {
                name: 'format',
                detail: 'The pattern by which to format the number, enclosed in quotation marks.',
                example: '"$0.00"',
            },
        ],
    },
    {
        n: 'TRIM',
        t: 12,
        d: 'Removes leading, trailing, and repeated spaces in text.',
        a: 'Removes space characters.',
        p: [
            {
                name: 'text',
                detail: 'The text or reference to a cell containing text to be trimmed.',
                example: '" lorem ipsum"',
            },
        ],
    },
    {
        n: 'VALUE',
        t: 12,
        d: 'Converts a string in any of the date, time or number formats that Google Sheets understands into a number.',
        a: 'Converts a date/time/number string into a number.',
        p: [{ name: 'text', detail: 'The string containing the value to be converted.', example: '"123"' }],
    },
    {
        n: 'PROPER',
        t: 12,
        d: 'Capitalizes each word in a specified string.',
        a: 'Capitalizes each word in a specified string.',
        p: [
            {
                name: 'text_to_capitalize',
                detail: 'The text which will be returned with the first letter of each word in uppercase and all other letters in lowercase.',
                example: '"united states"',
            },
        ],
    },
    {
        n: 'SUMX2MY2',
        t: 14,
        d: 'Calculates the sum of the differences of the squares of values in two arrays.',
        a: 'Sum of the differences of squares.',
        p: [
            {
                name: 'array_x',
                detail: 'The array or range of values whose squares will be reduced by the squares of corresponding entries in `array_y` and added together.',
                example: 'A2:A100',
            },
            {
                name: 'array_y',
                detail: 'The array or range of values whose squares will be subtracted from the squares of corresponding entries in `array_x` and added together.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'SUMX2PY2',
        t: 14,
        d: 'Calculates the sum of the sums of the squares of values in two arrays.',
        a: 'Sum of the sums of squares.',
        p: [
            {
                name: 'array_x',
                detail: 'The array or range of values whose squares will be added to the squares of corresponding entries in `array_y` and added together.',
                example: 'A2:A100',
            },
            {
                name: 'array_y',
                detail: 'The array or range of values whose squares will be added to the squares of corresponding entries in `array_x` and added together.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'SUMXMY2',
        t: 14,
        d: 'Calculates the sum of the squares of differences of values in two arrays.',
        a: 'Sum of the squares of differences.',
        p: [
            {
                name: 'array_x',
                detail: 'The array or range of values that will be reduced by corresponding entries in `array_y`, squared, and added together.',
                example: 'A2:A100',
            },
            {
                name: 'array_y',
                detail: 'The array or range of values that will be subtracted from corresponding entries in `array_x`, the result squared, and all such results added together.',
                example: 'B2:B100',
            },
        ],
    },
    {
        n: 'SUMPRODUCT',
        t: 14,
        d: 'Calculates the sum of the products of corresponding entries in two equal-sized arrays or ranges.',
        a: 'Sum of products of elements in two arrays.',
        p: [
            {
                name: 'array1',
                detail: 'The first array or range whose entries will be multiplied with corresponding entries in the second such array or range.',
                example: 'A2:C5',
            },
            {
                name: 'array2',
                detail: 'The second array or range whose entries will be multiplied with corresponding entries in the first such array or range.',
                example: 'D2:F5',
            },
        ],
    },
    {
        n: 'NA',
        t: 15,
        d: 'Returns the "value not available" error, `#N/A`.',
        a: 'The `#N/A` error.',
        p: [],
    },
    {
        n: 'ISBLANK',
        t: 15,
        d: 'Checks whether the referenced cell is empty.',
        a: 'Whether the referenced cell is empty.',
        p: [{ name: 'value', detail: 'Reference to the cell that will be checked for emptiness.', example: 'A2' }],
    },
    {
        n: 'ISERR',
        t: 15,
        d: 'Checks whether a value is an error other than `#N/A`.',
        a: 'Whether a value is an error other than `#n/a`.',
        p: [{ name: 'value', detail: 'The value to be verified as an error type other than `#N/A`.', example: 'A2' }],
    },
    {
        n: 'ISERROR',
        t: 15,
        d: 'Checks whether a value is an error.',
        a: 'Whether a value is an error.',
        p: [{ name: 'value', detail: 'The value to be verified as an error type.', example: 'A2' }],
    },
    {
        n: 'ISLOGICAL',
        t: 15,
        d: 'Checks whether a value is `TRUE` or `FALSE`.',
        a: 'Whether a value is `true` or `false`.',
        p: [{ name: 'value', detail: 'The value to be verified as a logical `TRUE` or `FALSE`.', example: 'A2' }],
    },
    {
        n: 'ISNA',
        t: 15,
        d: 'Checks whether a value is the error `#N/A`.',
        a: 'Whether a value is the error `#n/a`.',
        p: [{ name: 'value', detail: 'The value to be compared with the error value `#N/A`.', example: 'A2' }],
    },
    {
        n: 'ISNONTEXT',
        t: 15,
        d: 'Checks whether a value is non-textual.',
        a: 'Whether a value is non-textual.',
        p: [{ name: 'value', detail: 'The value to be checked.', example: 'A2' }],
    },
    {
        n: 'ISNUMBER',
        t: 15,
        d: 'Checks whether a value is a number.',
        a: 'Whether a value is a number.',
        p: [{ name: 'value', detail: 'The value to be verified as a number.', example: 'A2' }],
    },
    {
        n: 'ISTEXT',
        t: 15,
        d: 'Checks whether a value is text.',
        a: 'Whether a value is text.',
        p: [{ name: 'value', detail: 'The value to be verified as text.', example: 'A2' }],
    },
    {
        n: 'TYPE',
        t: 15,
        d: 'Returns a number associated with the type of data passed into the function.',
        a: 'Get the type of a value.',
        p: [{ name: 'value', detail: 'The value whose type is to be determined.', example: 'C4' }],
    },
    {
        n: 'ERROR.TYPE',
        t: 15,
        d: 'Returns the number of the error a value holds: 1 for `#NULL!`, 2 `#DIV/0!`, 3 `#VALUE!`, 4 `#REF!`, 5 `#NAME?`, 6 `#NUM!`, 7 `#N/A`. A value that is no error gives `#N/A`.',
        a: 'Number of an error.',
        p: [{ name: 'error_val', detail: 'The value to check, usually a cell reference.', example: 'A2' }],
    },
    {
        n: 'N',
        t: 15,
        d: 'Returns the argument provided as a number. Text is converted to 0 and errors are returned as-is.',
        a: 'Argument provided as a number.',
        p: [{ name: 'value', detail: 'The argument to be converted to a number.', example: 'A2' }],
    },
];

const HELP_BY_NAME = new Map(HELP.map((fn) => [fn.n, fn]));

// An argument past the required ones is optional, and one of a function with no last argument repeats.
export const FUNCTION_LIST: readonly FormulaFunctionEntry[] = Array.from(FUNCTION_ARITY, ([name, [min, max]]) => {
    const help = HELP_BY_NAME.get(name) ?? { n: name, t: -1, d: '', a: '', p: [] };
    const p = help.p.map((param, at) => ({
        ...param,
        optional: at >= min,
        repeats: max === MAX_ARGUMENTS && at >= min,
    }));
    return { ...help, p };
});

// Each function by its name, for the hint under a typed function and the check whether a typed name is one.
export const FUNCTIONS_BY_NAME: ReadonlyMap<string, FormulaFunctionEntry> = new Map(
    FUNCTION_LIST.map((fn) => [fn.n, fn]),
);
