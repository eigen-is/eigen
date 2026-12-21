// Handles the call event from the stream. It names no call, so the tab asks again which ones it may see.

import type { QueryClient } from '@tanstack/react-query';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { invalidateLiveCalls } from './hooks/keys';

export function handleCallSSEvent(event: SSEvent, queryClient: QueryClient): void {
    if (event.type === SSEventType.CALL_CHANGED) invalidateLiveCalls(queryClient);
}
