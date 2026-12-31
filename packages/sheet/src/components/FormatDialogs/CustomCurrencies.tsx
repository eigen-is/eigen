// The Custom currencies dialog, opened from Format > Number: a currency symbol and a layout, such as symbol first
// with two decimals, which buildCurrencyPattern turns into the number format Apply sets on the selection.

import { numberDisplay } from '@workspace/formula/format';
import { FieldError } from '@workspace/ui/components/field';
import { Input } from '@workspace/ui/components/input';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { useId, useState } from 'react';
import { CURRENCIES, MENU_CURRENCY } from '../../state';
import { FormatDialog, PresetList, PresetRow } from './format-dialog';
import type { CurrencyVariantId } from './format-pattern';
import { buildCurrencyPattern, CURRENCY_VARIANT_IDS, currencySymbol } from './format-pattern';

// Each currency with 1000.12 in its own layout.
const LISTED_CURRENCIES = CURRENCIES.map((currency) => ({
    ...currency,
    example: numberDisplay(
        1000.12,
        buildCurrencyPattern(currency.value, currency.pos === 'after' ? 'symbolLast' : 'symbolFirst'),
    ),
}));
type ListedCurrency = (typeof LISTED_CURRENCIES)[number];

export function CustomCurrencies() {
    const [picked, setPicked] = useState(LISTED_CURRENCIES.find((currency) => currency.value === MENU_CURRENCY));
    const [typed, setTyped] = useState('');
    const [variantId, setVariantId] = useState<CurrencyVariantId>('symbolFirst');
    const problemId = useId();

    const shown = picked?.value ?? typed;
    const symbol = currencySymbol(shown);
    // Only a typed text filters, so a picked currency keeps the whole list in view.
    const needle = typed.trim().toLowerCase();
    const currencies = picked
        ? LISTED_CURRENCIES
        : LISTED_CURRENCIES.filter((c) => [c.name, c.code].some((text) => text.toLowerCase().includes(needle)));

    // A picked currency takes its own side of the number and keeps the rounding chosen.
    const selectCurrency = (currency: ListedCurrency) => {
        const rounded = variantId === 'symbolFirstRounded' || variantId === 'symbolLastRounded';
        const after = currency.pos === 'after';
        setPicked(currency);
        setVariantId(
            rounded ? (after ? 'symbolLastRounded' : 'symbolFirstRounded') : after ? 'symbolLast' : 'symbolFirst',
        );
    };

    return (
        <FormatDialog
            title="Custom currencies"
            pattern={buildCurrencyPattern(symbol, variantId)}
            changed={shown !== MENU_CURRENCY || variantId !== 'symbolFirst'}
            missing={symbol ? undefined : 'Add a currency symbol'}
        >
            {(problem) => (
                <>
                    <div className="flex flex-col gap-1.5">
                        <div className="flex items-center gap-2">
                            <Input
                                className="flex-1"
                                aria-label="Currency symbol"
                                aria-invalid={problem !== undefined}
                                aria-describedby={problem && problemId}
                                value={shown}
                                onChange={(e) => {
                                    setPicked(undefined);
                                    setTyped(e.target.value);
                                }}
                            />
                            <OptionSelect
                                aria-label="Layout"
                                value={variantId}
                                onChange={setVariantId}
                                options={CURRENCY_VARIANT_IDS.map((value) => ({
                                    value,
                                    label: symbol ? numberDisplay(1000, buildCurrencyPattern(symbol, value)) : '',
                                }))}
                                className="w-40"
                            />
                        </div>
                        {problem && <FieldError id={problemId}>{problem}</FieldError>}
                    </div>
                    <PresetList>
                        {currencies.map((currency) => (
                            <PresetRow
                                key={currency.name}
                                active={currency === picked}
                                onPick={() => selectCurrency(currency)}
                            >
                                <span>{currency.name}</span>
                                <span className="text-muted-foreground">{currency.example}</span>
                            </PresetRow>
                        ))}
                    </PresetList>
                </>
            )}
        </FormatDialog>
    );
}
