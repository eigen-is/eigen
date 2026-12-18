// A rule in one line and one small picture, as a list of rules shows it: "Greater than 15" beside its colors, or
// "Drop-down: Open, Done" beside an icon of its type. It also names every condition a conditional format can hold, so
// the list and the places that pick a condition, such as the Format menu, show the same words.

import type { ConditionalFormatConditionName, DataValidationRule } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, DefaultRuleRecord } from '@workspace/lib/sheets/ops';
import type { LucideIcon } from 'lucide-react';
import { Calendar, Hash, Ruler, SquareCheck, SquareChevronDown, Type } from 'lucide-react';
import { iscelldata } from '../../engine/formula-utils';
import type { Context } from '../../state';
import { conditionPhrase, ruleFormula } from '../../state';

// A label such as "Equal to" keeps its last word, because the rule's value comes after it.
export const CONDITION_LABELS: Readonly<Record<ConditionalFormatConditionName, string>> = {
    greaterThan: 'Greater than',
    greaterThanOrEqual: 'Greater than or equal to',
    lessThan: 'Less than',
    lessThanOrEqual: 'Less than or equal to',
    equal: 'Equal to',
    notEqual: 'Not equal to',
    between: 'Between',
    notBetween: 'Not between',
    textContains: 'Text contains',
    occurrenceDate: 'Date is',
    duplicateValue: 'Duplicate value',
    top10: 'Top 10',
    top10_percent: 'Top 10%',
    last10: 'Last 10',
    last10_percent: 'Last 10%',
    aboveAverage: 'Above average',
    belowAverage: 'Below average',
    formula: 'Formula',
};

// What a duplicateValue rule whose value is '1' formats instead.
export const UNIQUE_VALUE_LABEL = 'Unique value';

// Keyed loosely, as a stored rule's type is a plain string another program can have written.
const VALIDATION_TYPES: Readonly<Record<string, { label: string; icon: LucideIcon } | undefined>> = {
    dropdown: { label: 'Drop-down', icon: SquareChevronDown },
    checkbox: { label: 'Tick box', icon: SquareCheck },
    number: { label: 'Number', icon: Hash },
    number_integer: { label: 'Whole number', icon: Hash },
    number_decimal: { label: 'Decimal number', icon: Hash },
    text_content: { label: 'Text', icon: Type },
    text_length: { label: 'Text length', icon: Ruler },
    date: { label: 'Date', icon: Calendar },
};

export function describeRule(rule: Readonly<ConditionalFormatRecord>, ctx: Pick<Context, 'book'>): string {
    switch (rule.type) {
        case 'colorGradation':
            return 'Color scale';
        case 'dataBar':
            return 'Data bar';
        case 'default':
            return describeDefaultRule(rule, ctx);
    }
}

function describeDefaultRule(rule: Readonly<DefaultRuleRecord>, ctx: Pick<Context, 'book'>): string {
    const label = CONDITION_LABELS[rule.conditionName];
    const [first, second] = rule.conditionValue;
    if (rule.conditionName === 'formula') return `${label} ${ruleFormula(ctx, rule)}`;
    if (first === undefined) return label;
    switch (rule.conditionName) {
        case 'between':
        case 'notBetween':
            return second === undefined ? label : `${label} ${first} and ${second}`;
        case 'top10':
            return `Top ${first}`;
        case 'top10_percent':
            return `Top ${first}%`;
        case 'last10':
            return `Last ${first}`;
        case 'last10_percent':
            return `Last ${first}%`;
        case 'duplicateValue':
            return first === '1' ? UNIQUE_VALUE_LABEL : label;
        case 'aboveAverage':
        case 'belowAverage':
            return label;
        default:
            return `${label} ${first}`;
    }
}

export function describeValidation(rule: Readonly<DataValidationRule>): string {
    const { type, type2, value1 } = rule;
    const label = VALIDATION_TYPES[type]?.label ?? type;
    if (type === 'checkbox') return label;
    if (type === 'dropdown') {
        return iscelldata(value1) ? `${label} from ${value1}` : `${label}: ${value1.split(',').join(', ')}`;
    }
    if (type2 === 'include') return `${label} includes ${value1}`;
    if (type2 === 'exclude') return `${label} does not include ${value1}`;
    return `${label} ${conditionPhrase(rule)}`.trimEnd();
}

const SWATCH_CLASS = 'flex h-6 w-8 shrink-0 items-center rounded border border-border';

export function RuleSwatch({ rule }: { rule: Readonly<ConditionalFormatRecord> }) {
    if (rule.type === 'default') {
        const { cellColor, textColor } = rule.format;
        return (
            <div
                className={`${SWATCH_CLASS} justify-center text-2xs font-medium`}
                style={{ backgroundColor: cellColor ?? undefined, color: textColor ?? undefined }}
            >
                Ab
            </div>
        );
    }
    if (rule.type === 'colorGradation') {
        return <div className={SWATCH_CLASS} style={{ background: scaleGradient(rule.format) }} />;
    }
    const [color] = rule.format;
    return (
        <div className={`${SWATCH_CLASS} px-0.5`}>
            <div className="h-3 w-5 rounded-sm" style={{ backgroundColor: color }} />
        </div>
    );
}

// Drawn from the lowest value's color to the highest's, which is stored first.
export function scaleGradient(colors: readonly string[]): string {
    return `linear-gradient(to right, ${colors.toReversed().join(', ')})`;
}

export function ValidationSwatch({ rule }: { rule: Readonly<DataValidationRule> }) {
    const Icon = VALIDATION_TYPES[rule.type]?.icon ?? SquareCheck;
    return (
        <div className={`${SWATCH_CLASS} justify-center text-muted-foreground`}>
            <Icon className="size-4" aria-hidden="true" />
        </div>
    );
}
