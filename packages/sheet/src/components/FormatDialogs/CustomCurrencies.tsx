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

type Currency = (typeof CURRENCIES)[number];

// The euro first, then the rest by name, each with 1000.12 in its own layout.
const LISTED_CURRENCIES = [...CURRENCIES]
    .sort((a, b) => {
        if (a.code === 'EUR') return -1;
        if (b.code === 'EUR') return 1;
        return a.name.localeCompare(b.name);
    })
    .map((currency) => ({
        ...currency,
        example: numberDisplay(
            1000.12,
            buildCurrencyPattern(currency.value, currency.pos === 'after' ? 'symbolLast' : 'symbolFirst'),
        ),
    }));

export function CustomCurrencies() {
    const [typedSymbol, setTypedSymbol] = useState<string>(MENU_CURRENCY);
    const symbol = currencySymbol(typedSymbol);
    const [variantId, setVariantId] = useState<CurrencyVariantId>('symbolFirst');
    const [selectedName, setSelectedName] = useState<string | null>(
        () => CURRENCIES.find((c) => c.value === MENU_CURRENCY)?.name ?? null,
    );
    // The field holds the active symbol, and only text the user typed filters the list. A prefilled or picked symbol
    // keeps the whole list in view.
    const [query, setQuery] = useState('');
    const problemId = useId();

    const needle = query.trim().toLowerCase();
    const currencies = needle
        ? LISTED_CURRENCIES.filter((c) => [c.name, c.code].some((text) => text.toLowerCase().includes(needle)))
        : LISTED_CURRENCIES;

    // A picked currency takes its own side of the number and keeps the rounding chosen.
    const selectCurrency = (currency: Currency) => {
        const rounded = variantId === 'symbolFirstRounded' || variantId === 'symbolLastRounded';
        const after = currency.pos === 'after';
        setTypedSymbol(currency.value);
        setQuery('');
        setSelectedName(currency.name);
        setVariantId(
            rounded ? (after ? 'symbolLastRounded' : 'symbolFirstRounded') : after ? 'symbolLast' : 'symbolFirst',
        );
    };

    return (
        <FormatDialog
            title="Custom currencies"
            pattern={buildCurrencyPattern(symbol, variantId)}
            changed={typedSymbol !== MENU_CURRENCY || variantId !== 'symbolFirst'}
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
                                value={typedSymbol}
                                onChange={(e) => {
                                    setTypedSymbol(e.target.value);
                                    setQuery(e.target.value);
                                    setSelectedName(null);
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
                                active={currency.name === selectedName}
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
