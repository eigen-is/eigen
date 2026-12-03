// The error values of a formula. Each kind the engine computes is one frozen object, so an error is told from
// another by identity and never by its text. An error the engine does not know, which only a file can bring in, is
// carried as an object of its own with code 0.

import { ValueType } from './value';

export type FormulaError = {
    readonly type: typeof ValueType.Error;
    readonly text: string;
    // Where the error sits in the list below, which is what a cell stores.
    readonly code: number;
};

export const NULL = errorValue(1, '#NULL!');
export const DIV0 = errorValue(2, '#DIV/0!');
export const VALUE = errorValue(3, '#VALUE!');
export const REF = errorValue(4, '#REF!');
export const NAME = errorValue(5, '#NAME?');
export const NUM = errorValue(6, '#NUM!');
export const NA = errorValue(7, '#N/A');
export const SPILL = errorValue(8, '#SPILL!');
export const CALC = errorValue(9, '#CALC!');
// Ours, for a formula whose text does not parse.
export const ERROR = errorValue(10, '#ERROR!');

export const ERRORS: readonly FormulaError[] = Object.freeze([
    NULL,
    DIV0,
    VALUE,
    REF,
    NAME,
    NUM,
    NA,
    SPILL,
    CALC,
    ERROR,
]);

// The error a text such as #N/A names, in any letter case.
export function errorOf(text: string): FormulaError {
    const upper = text.toUpperCase();
    return ERRORS.find((error) => error.text === upper) ?? errorValue(0, upper);
}

function errorValue(code: number, text: string): FormulaError {
    return Object.freeze({ type: ValueType.Error, text, code });
}
