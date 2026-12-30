// The stored reference of a test's fixture, such as the id of a share entry, a member or a message's author, from the
// text a test writes. It holds to the form Eigen stores, so a fixture can't name a person in a form no real row has.

import type { Reference } from '../types/owner';
import { parseReference } from '../types/owner';
import { present } from './present';

export function testRef(value: string): Reference {
    return present(parseReference(value), `a reference in ${value}`).ref;
}
