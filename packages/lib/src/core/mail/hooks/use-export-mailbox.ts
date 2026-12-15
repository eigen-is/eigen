// Download a whole mailbox, a person's own or a team's, as one zip that the browser saves straight to disk while the
// server streams it. Space's Mail settings call it from each account's row. A refusal, such as a session that ended,
// loads in the hidden frame instead and is toasted.

import { getMailExportUrl } from '@workspace/lib/api';
import { useCallback } from 'react';
import { onMutationError } from '../../api-error';
import { submitDownload } from '../../download';

export function useExportMailbox(): (ownerId: string) => void {
    return useCallback((ownerId) => submitDownload(getMailExportUrl(ownerId), {}, onMutationError, 'get'), []);
}
