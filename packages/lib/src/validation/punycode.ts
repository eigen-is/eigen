// Turns the `xn--` form of one domain label back into the letters people read, such as `xn--mnchen-3ya` into `münchen`.
// A browser's URL only goes the other way and Node's decoder is not in a browser, so cleanAddress asks here on both
// sides. It is the decoder of RFC 3492 § 6.2, with the numbers from its § 5.

const FIRST_CODE_POINT = 128;
const LAST_CODE_POINT = 0x10ffff;
const FIRST_BIAS = 72;

// DNS allows a label of 63 characters. A longer one is no name, and decoding is slow on a hostile sender's 100 KB.
const LABEL_MAX_LENGTH = 63;

// A label that stands for no letters comes back as it is.
export function decodeLabel(label: string): string {
    if (!label.startsWith('xn--') || label.length > LABEL_MAX_LENGTH) return label;
    const encoded = label.slice(4);
    const hyphen = encoded.lastIndexOf('-');
    const letters = [...encoded.slice(0, Math.max(hyphen, 0))];
    let codePoint = FIRST_CODE_POINT;
    let bias = FIRST_BIAS;
    let index = 0;

    for (let at = hyphen + 1; at < encoded.length; ) {
        const before = index;
        for (let weight = 1, k = 36; ; k += 36) {
            const digit = Number.parseInt(encoded[at++] ?? '', 36);
            if (Number.isNaN(digit)) return label;
            // RFC 3492 counts a to z before 0 to 9, and base 36 the other way round.
            const value = (digit + 26) % 36;
            index += value * weight;
            const threshold = Math.min(Math.max(k - bias, 1), 26);
            if (value < threshold) break;
            weight *= 36 - threshold;
        }
        const size = letters.length + 1;
        bias = nextBias(index - before, size, before === 0);
        codePoint += Math.floor(index / size);
        if (codePoint > LAST_CODE_POINT) return label;
        index %= size;
        letters.splice(index++, 0, String.fromCodePoint(codePoint));
    }
    return letters.join('');
}

function nextBias(distance: number, size: number, isFirst: boolean): number {
    let delta = Math.floor(distance / (isFirst ? 700 : 2));
    delta += Math.floor(delta / size);
    let k = 0;
    for (; delta > 455; k += 36) delta = Math.floor(delta / 35);
    return k + Math.floor((36 * delta) / (delta + 38));
}
