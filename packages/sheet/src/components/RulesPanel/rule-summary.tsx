// A rule in one line and one small picture, as a list of rules shows it: "Greater than 15" beside its look, or
// "Drop-down: Open, Done" beside an icon of its type. It also names every type of validation and every
// condition a conditional format can hold, so the list and whatever picks one show the same words.

import { formatDateOnly, isCalendarDay } from '@workspace/lib/date';
import type { ConditionalFormatConditionName, DataValidationRule } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, DefaultRuleRecord } from '@workspace/lib/sheets/ops';
import { cn } from '@workspace/ui/lib/utils';
import type { LucideIcon } from 'lucide-react';
import { Calendar, Hash, Ruler, SquareCheck, SquareChevronDown, Type } from 'lucide-react';
import type { Context, ValidationKind } from '../../state';
import { conditionPhrase, refText, ruleFormula, validationKind } from '../../state';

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
    top10: 'Top',
    top10_percent: 'Top percent',
    last10: 'Bottom',
    last10_percent: 'Bottom percent',
    aboveAverage: 'Above average',
    belowAverage: 'Below average',
    formula: 'Formula',
};

// What a duplicateValue rule whose value is '1' formats instead.
export const UNIQUE_VALUE_LABEL = 'Unique value';

// Keyed by the type of a rule, a whole number by its kind, as a validation draft names them.
export const VALIDATION_TYPES: Readonly<Record<ValidationKind, { label: string; icon: LucideIcon }>> = {
    list: { label: 'Drop-down', icon: SquareChevronDown },
    tickBox: { label: 'Tick box', icon: SquareCheck },
    number: { label: 'Number', icon: Hash },
    whole: { label: 'Whole number', icon: Hash },
    text: { label: 'Text', icon: Type },
    length: { label: 'Text length', icon: Ruler },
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
        case 'top10_percent':
            return `Top ${first}%`;
        case 'last10_percent':
            return `Bottom ${first}%`;
        case 'duplicateValue':
            return first === '1' ? UNIQUE_VALUE_LABEL : label;
        case 'aboveAverage':
        case 'belowAverage':
            return label;
        case 'occurrenceDate': {
            const day = String(first);
            return `${label} ${isCalendarDay(day) ? formatDateOnly(day) : day}`;
        }
        default:
            return `${label} ${first}`;
    }
}

export function describeValidation(rule: Readonly<DataValidationRule>, { book }: Pick<Context, 'book'>): string {
    const { label } = VALIDATION_TYPES[validationKind(rule)];
    if (rule.type === 'tickBox') return label;
    if (rule.type === 'list') {
        if ('source' in rule) return `${label} from ${refText(book, rule.source)}`;
        return `${label}: ${rule.options.map(({ text }) => text).join(', ')}`;
    }
    return `${label} ${conditionPhrase(rule)}`;
}

const SWATCH_CLASS = 'flex h-6 w-8 shrink-0 items-center rounded border border-border';
// A rule's swatch shows the look a cell gets, and cells are on white in dark mode too.
const PAPER_SWATCH_CLASS = cn(SWATCH_CLASS, 'eigen-paper bg-background');

export function RuleSwatch({ rule }: { rule: Readonly<ConditionalFormatRecord> }) {
    if (rule.type === 'default') {
        const { fc, bg, bl, it, un, cl } = rule.look;
        return (
            <div
                className={cn(
                    PAPER_SWATCH_CLASS,
                    'justify-center text-2xs font-medium',
                    bl && 'font-bold',
                    it && 'italic',
                )}
                // Two Tailwind classes would each set the line, so the style holds both.
                style={{
                    backgroundColor: bg,
                    color: fc,
                    textDecorationLine: `${un ? 'underline' : ''} ${cl ? 'line-through' : ''}`.trim() || undefined,
                }}
            >
                Ab
            </div>
        );
    }
    if (rule.type === 'colorGradation') {
        return (
            <div
                className={PAPER_SWATCH_CLASS}
                style={{ background: scaleGradient(rule.stops.map(({ color }) => color)) }}
            />
        );
    }
    return (
        <div className={cn(PAPER_SWATCH_CLASS, 'px-0.5')}>
            <div className="h-3 w-5 rounded-sm" style={{ backgroundColor: rule.color }} />
        </div>
    );
}

// Drawn from the lowest value's color, which comes first, to the highest's.
export function scaleGradient(colors: readonly string[]): string {
    return `linear-gradient(to right, ${colors.join(', ')})`;
}

export function ValidationSwatch({ rule }: { rule: Readonly<DataValidationRule> }) {
    const Icon = VALIDATION_TYPES[validationKind(rule)].icon;
    return (
        <div className={cn(SWATCH_CLASS, 'justify-center text-muted-foreground')}>
            <Icon className="size-4" aria-hidden="true" />
        </div>
    );
}
