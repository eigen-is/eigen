import { describe, expect, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import { accountsFrom, NO_ACCOUNTS, NotConvertedError } from '../../lib/user/update-accounts';

const ANNA = { id: 'annaAAAAAAAAAAAAAAAAAAAAAAAAAAAA', email: 'Anna@acme.test' };
const OUTSIDER = { id: 'outsiderBBBBBBBBBBBBBBBBBBBBBBBB', email: 'freelancer@other.test' };
const GONE_ID = 'goneCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const GUEST_ID = 'guestDDDDDDDDDDDDDDDDDDDDDDDDDDD';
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

    test('an international address is the same person in either spelling', () => {
        const mia = { id: 'miaEEEEEEEEEEEEEEEEEEEEEEEEEEEEE', email: 'mia@xn--mnchen-3ya.de' };
        const accounts = accountsFrom(() => [mia], onAcme);
        for (const domain of ['xn--mnchen-3ya.de', 'München.de']) {
            expect(accounts.convertAddress(`mia@${domain}`)).toBe(testRef(mia.id));
            expect(accounts.convertAddress(`zoe@${domain}`)).toBe(testRef('zoe@münchen.de'));
            expect(accounts.convertActor(GUEST_ID, `zoe@${domain}`)).toBe(testRef('zoe@münchen.de'));
        }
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

    // A history row stored the account id beside the address until 0.5.0.
    test("a history row's actor keeps its id on the member domain, a deleted member's included", () => {
        const accounts = accountsFrom(() => [ANNA], onAcme);
        expect(accounts.convertActor(ANNA.id, 'Anna@acme.test')).toBe(testRef(ANNA.id));
        expect(accounts.convertActor(GONE_ID, 'gone@acme.test')).toBe(testRef(GONE_ID));
    });

    test("a history row's actor is a member's id outside the mail domain, and else the guest's address", () => {
        const accounts = accountsFrom(() => [ANNA, OUTSIDER], onAcme);
        expect(accounts.convertActor(OUTSIDER.id, 'freelancer@other.test')).toBe(testRef(OUTSIDER.id));
        expect(accounts.convertActor(GUEST_ID, 'Jan@Other.test')).toBe(testRef('jan@other.test'));
    });

    test("a history row's actor with no address keeps its id", () => {
        const accounts = accountsFrom(() => [ANNA], onAcme);
        expect(accounts.convertActor(GONE_ID, '')).toBe(testRef(GONE_ID));
    });

    test("a history row's actor that names no one is nobody, such as an address an older validator let in", () => {
        const accounts = accountsFrom(() => [ANNA], onAcme);
        expect(accounts.convertActor(GUEST_ID, 'jan@localhost')).toBeNull();
        expect(accounts.convertActor('not-an-id', '')).toBeNull();
    });

    test('with no accounts every question is refused with a 503 that names the update', () => {
        const refusal = new NotConvertedError();
        expect(refusal.status).toBe(503);
        expect(refusal.message).toBe('This database was made before Eigen 0.5.0 and was not converted at the update');
        expect(() => NO_ACCOUNTS.convertAddress('anna@acme.test')).toThrow(NotConvertedError);
        expect(() => NO_ACCOUNTS.convertAddress('jan@other.test')).toThrow(refusal.message);
        expect(() => NO_ACCOUNTS.convertActor(ANNA.id, 'anna@acme.test')).toThrow(NotConvertedError);
    });
});
