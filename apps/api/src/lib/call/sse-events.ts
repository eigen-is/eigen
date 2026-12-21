// Builds the event that tells an open tab a call it may see changed, such as when somebody joined.

import type { SSEventCall } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';

export function buildCallChangedEvent(ownerId: string): SSEventCall {
    return { type: SSEventType.CALL_CHANGED, ownerId };
}
