// The current sheet's images and charts over the grid, in their one paint order, DOM order being paint order, with one
// menu for a right-click and a long press, and the z-order keys and crop mode of the selected one. The overlay renders
// it, once for the whole sheet.

import { useMediaResolver } from '@workspace/lib/drive';
import type { FloatingRecordItem } from '@workspace/lib/sheets';
import { floatingOf } from '@workspace/lib/sheets';
import { downloadChartImage } from '@workspace/ui/components/charts';
import { ObjectContextMenu, useContextMenu } from '@workspace/ui/components/context-menu';
import { useZOrderHotkeys } from '@workspace/ui/components/properties-panel';
import { useLongPress } from '@workspace/ui/hooks/use-long-press';
import { useNudgeBurst } from '@workspace/ui/hooks/use-nudge-burst';
import { useContext, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { copyActiveObject, selectFloatingObject, sheetChartClipboardItem } from '../../state';
import { deleteFloatingObject, duplicateFloatingObject, reorderFloatingObject } from '../../state/writers/objects';
import { ChartContent } from './ChartContent';
import { FloatingObjectFrame } from './FloatingObjectFrame';
import { ImageContent } from './ImageContent';
import { useSelectedImageActions } from './use-image-actions';

export function FloatingObjects() {
    const { getContext, setContext, beginGesture } = useContext(WorkbookContext);
    const { resolveMediaPath } = useMediaResolver();
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const sheet = book.sheet(currentSheetId);
    const items = sheet ? floatingOf(sheet.records('image'), sheet.records('chart')) : [];
    const activeObject = useWorkbook((c) => c.activeObject);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    const [ringLayer, setRingLayer] = useState<HTMLDivElement | null>(null);
    const imageActions = useSelectedImageActions();
    const beginNudge = useNudgeBurst(beginGesture);

    // The menu acts on the object it opened on, which it selects, so Cut and Copy reach the Workbook's listener.
    const contextMenu = useContextMenu<FloatingRecordItem>();
    const select = (item: FloatingRecordItem) =>
        setContext((ctx) => selectFloatingObject(ctx, { kind: item.kind, id: item.id }));
    const longPress = useLongPress<FloatingRecordItem>((item, x, y) => {
        select(item);
        contextMenu.openAt(item, x, y);
    });

    useZOrderHotkeys(allowEdit && activeObject != null, (op) => {
        const active = getContext().activeObject;
        if (active) setContext((ctx, apply) => reorderFloatingObject(ctx, apply, active, op));
    });

    const menuItem = contextMenu.item;
    // A chart that draws #REF! or too much data has no item, and no Download image.
    const menuChart = menuItem?.kind === 'chart' ? sheetChartClipboardItem({ book }, menuItem.object) : null;

    return (
        <div id="sheet-floating-objects">
            {items.map((item) => {
                const active = activeObject?.kind === item.kind && activeObject.id === item.id;
                return (
                    <FloatingObjectFrame
                        key={item.id}
                        item={item}
                        active={active}
                        ringLayer={ringLayer}
                        cropSrc={active ? imageActions?.cropSrc : undefined}
                        onCrop={active && imageActions?.canCrop ? imageActions.onCrop : undefined}
                        beginNudge={beginNudge}
                        longPress={longPress.bind(item)}
                        onContextMenu={(e) => {
                            select(item);
                            contextMenu.handleContextMenu(e, item);
                        }}
                    >
                        {(box) =>
                            item.kind === 'image' ? (
                                <ImageContent image={{ ...item.object, ...box }} />
                            ) : (
                                <ChartContent id={item.id} chart={item.object} box={box} />
                            )
                        }
                    </FloatingObjectFrame>
                );
            })}
            <div ref={setRingLayer} />
            <ObjectContextMenu
                contextMenu={contextMenu}
                canEdit={allowEdit}
                imagePath={menuItem?.kind === 'image' ? resolveMediaPath(menuItem.object.mediaName) : undefined}
                imageActions={menuItem?.kind === 'image' ? imageActions : undefined}
                onDownloadImage={menuChart ? () => downloadChartImage(menuChart) : undefined}
                onArrange={(op) =>
                    menuItem && setContext((ctx, apply) => reorderFloatingObject(ctx, apply, menuItem, op))
                }
                onCut={() => copyActiveObject(true)}
                onCopy={() => copyActiveObject(false)}
                onDuplicate={() =>
                    menuItem && setContext((ctx, apply) => duplicateFloatingObject(ctx, apply, menuItem))
                }
                onDelete={() => menuItem && setContext((ctx, apply) => deleteFloatingObject(ctx, apply, menuItem))}
            />
        </div>
    );
}
