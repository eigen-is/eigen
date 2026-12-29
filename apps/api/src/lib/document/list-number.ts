// A number as a list draws it: letters, a Roman numeral or digits. The docx and odt readers spell one here where it
// becomes text, as a numbered heading's does, since a heading of Eigen's has no number.

// A number as a list of the type draws it. Any type but the five shows it as it is.
export function spellListNumber(value: number, type: string | undefined): string {
    switch (type) {
        case 'a':
        case 'A': {
            // The 27th is aa and the 28th bb, as Word and LibreOffice count.
            const index = Math.max(1, value) - 1;
            const letters = String.fromCharCode(97 + (index % 26)).repeat(Math.floor(index / 26) + 1);
            return type === 'A' ? letters.toUpperCase() : letters;
        }
        case 'i':
            return toRoman(value).toLowerCase();
        case 'I':
            return toRoman(value);
        default:
            return String(value);
    }
}

const ROMAN_NUMERALS: [number, string][] = [
    [1000, 'M'],
    [900, 'CM'],
    [500, 'D'],
    [400, 'CD'],
    [100, 'C'],
    [90, 'XC'],
    [50, 'L'],
    [40, 'XL'],
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
];

function toRoman(value: number): string {
    if (value <= 0 || value >= 4000) return String(value);
    let rest = value;
    let roman = '';
    for (const [amount, numeral] of ROMAN_NUMERALS) {
        while (rest >= amount) {
            roman += numeral;
            rest -= amount;
        }
    }
    return roman;
}
