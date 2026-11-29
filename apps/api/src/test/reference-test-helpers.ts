import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';

// A fixture's reference, such as a share entry written straight to a mount as older data would hold it.
export function testRef(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is not a reference`);
    return parsed.ref;
}
