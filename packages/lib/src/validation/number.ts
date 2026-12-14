// What a form says under a number its route would refuse, such as a quota or how many backups to keep, or false for
// one that fits. An emptied number field reads as NaN, which never fits.

import { QUOTA_MIN_MB } from '../constants/settings';

export function wholeNumberProblem(value: number, min: number, max = Number.POSITIVE_INFINITY): string | false {
    if (Number.isInteger(value) && value >= min && value <= max) return false;
    if (max === Number.POSITIVE_INFINITY) return `Use a whole number, ${min} or more`;
    return `Use a whole number from ${min} to ${max.toLocaleString('en')}`;
}

export function quotaProblem(mb: number): string | false {
    return !(mb >= QUOTA_MIN_MB) && `Use at least ${QUOTA_MIN_MB} MB`;
}
