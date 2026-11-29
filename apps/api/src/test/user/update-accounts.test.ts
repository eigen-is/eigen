import { describe, expect, test } from 'bun:test';
import { accountsFrom, NO_ACCOUNTS, NotConvertedError } from '../../lib/user/update-accounts';
import { testRef } from '../reference-test-helpers';

const ANNA = { id: 'annaAAAAAAAAAAAAAAAAAAAAAAAAAAAA', email: 'Anna@acme.test' };
const OUTSIDER = { id: 'outsiderBBBBBBBBBBBBBBBBBBBBBBBB', email: 'freelancer@other.test' };
const onAcme = (address: string) => address.endsWith('@acme.test');

describe('the accounts the update pass converts with', () => {
    test('a member address gives the member id, in any case and with its id in its own case', () => {
        const accounts = accountsFrom(() => [ANNA, OUTSIDER], onAcme);
        expect(accounts.convertAddress('anna@acme.test')).toBe(testRef(ANNA.id));
        expect(accounts.convertAddress(' ANNA@ACME.TEST ')).toBe(testRef(ANNA.id));
    });

    test('a member whose address is outside the mail domain is a member like any other', () => {
        const accounts = accountsFrom(() => [ANNA, OUTSIDER], onAcme);
        expect(accounts.convertAddress('freelancer@other.test')).toBe(testRef(OUTSIDER.id));
    });

    test('an outside address no member holds stays an address, in lower case', () => {
        const accounts = accountsFrom(() => [ANNA], onAcme);
        expect(accounts.convertAddress('Jan@Other.test')).toBe(testRef('jan@other.test'));
    });

    test('an own-domain address no member holds is nobody', () => {
        const accounts = accountsFrom(() => [ANNA], onAcme);
        expect(accounts.convertAddress('gone@acme.test')).toBeNull();
    });

    test('a value that is no address is nobody', () => {
        const accounts = accountsFrom(() => [ANNA], onAcme);
        expect(accounts.convertAddress('not an address')).toBeNull();
    });

    test('the members are read at the first question, and once', () => {
        let reads = 0;
        const accounts = accountsFrom(() => {
            reads++;
            return [ANNA];
        }, onAcme);
        expect(reads).toBe(0);
        accounts.convertAddress('anna@acme.test');
        accounts.convertAddress('jan@other.test');
        expect(reads).toBe(1);
    });

    test('with no accounts every question is refused with a 503 that names the update', () => {
        const refusal = new NotConvertedError();
        expect(refusal.status).toBe(503);
        expect(refusal.message).toBe('This database was made before Eigen 0.5.0 and was not converted at the update');
        expect(() => NO_ACCOUNTS.convertAddress('anna@acme.test')).toThrow(NotConvertedError);
        expect(() => NO_ACCOUNTS.convertAddress('jan@other.test')).toThrow(refusal.message);
    });
});
