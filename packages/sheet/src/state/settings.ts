// What a host passes the Workbook: the stored document, whether the person may edit, the comment cards the grid marks,
// and the hooks it calls back, such as on a selection, a comment or a menu row that opens a panel of the host's.

import type { FloatingRecordItem } from '@workspace/lib/sheets';
import type { ChartRecord } from '@workspace/lib/sheets/ops';
import type { CommentEntry } from '@workspace/lib/types/chat';
import type { EigenClipboardImageItem } from '@workspace/lib/types/clipboard';
import type { CommentCard, CommentHoverTarget } from '@workspace/lib/types/comments';
import type { CommentLifecycleBundle } from '@workspace/ui/components/comments';
import type { RefObject } from 'react';
import type { RuleKind } from '../engine/book/records';
import type { BookDocument } from './session';
import type { Selection } from './types';

type CommentInfo = {
    card: CommentCard;
    entry: CommentEntry | undefined;
};

// The selected chart with the data its range resolves to, for the chart panel.
export type ChartPanelState = {
    id: string;
    chart: Readonly<ChartRecord>;
    sheetId: string;
    sheets: { id: string; name: string }[];
    categories: string[];
    seriesNames: string[];
    sketchCapped: boolean;
};

// The book's own type, under the name the host imports.
export type RulesKind = RuleKind;

export type Hooks = {
    afterSelectionChange?: (sheetId: string, selection: Selection) => void;
    onAddComment?: (row: number, column: number) => void;
    onDeleteComment?: (cardId: string) => void;
    commentLifecycle?: CommentLifecycleBundle;
    getCommentInfo?: (row: number, column: number) => CommentInfo | null;
    onCommentHover?: (target: CommentHoverTarget | null) => void;
    // The comment card's hold, which the grid reads to open no other card while it holds.
    commentCardHeld?: RefObject<boolean>;
    onInsertImage?: () => void;
    // The Eigen images of one paste, in one call, so the host inserts the ones it need not upload as one step.
    onPasteEigenImages?: (items: EigenClipboardImageItem[]) => void;
    onPasteImageFile?: (file: File) => void;
    // A pasted svg with no image items comes through onPasteImageFile instead.
    onPasteSvgFile?: (svg: string, imageItems: EigenClipboardImageItem[]) => void;
    // The item is one reference per record, so the app's setState bails while nothing changed.
    onActiveObjectChange?: (item: FloatingRecordItem | null) => void;
    onChartPanelChange?: (panel: ChartPanelState | null) => void;
    // A menu asks for the rules panel, which the host mounts in the right slot. A host without one gets no such row.
    onOpenRules?: (kind: RulesKind) => void;
};

export type Settings = {
    allowEdit?: boolean;
    // The host's document, read as the grid mounts: a host shows another document in a new Workbook.
    stored: BookDocument;
    hooks?: Hooks;
    // The cards by id. The grid repaints when this object changes, so a host passes a new one only with new cards.
    commentCards?: Record<string, CommentCard>;
    // Keep aspect ratio for the selected object's corner grips. The app owns it, so its panel checkbox shows the same.
    aspectLocked?: boolean;
};
