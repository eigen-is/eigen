// The current sheet's images and charts over the grid, in their one paint order, DOM order being paint order, with one
// right-click and long-press menu and the z-order keys for the selected one. The overlay renders it.

import { useMediaResolver } from '@workspace/lib/drive';
import type { FloatingRecordItem } from '@workspace/lib/sheets';
import { floatingOf } from '@workspace/lib/sheets';
import { downloadChartImage } from '@workspace/ui/components/charts';
import { ObjectContextMenu, useContextMenu } from '@workspace/ui/components/context-menu';
import { useZOrderHotkeys } from '@workspace/ui/components/properties-panel';
import { useLongPress } from '@workspace/ui/hooks/use-long-press';
import { useContext, useState } from 'react';
import { WorkbookContext } from '../../context';
import { copyActiveObject, selectFloatingObject, sheetChartClipboardItem } from '../../state';
import { deleteFloatingObject, duplicateFloatingObject, reorderFloatingObject } from '../../state/writers/objects';
import { ChartContent } from './ChartContent';
import { FloatingObjectFrame } from './FloatingObjectFrame';
import { ImageContent } from './ImageContent';

export function FloatingObjects() {
    const { context, setContext } = useContext(WorkbookContext);
    const { resolveMediaPath } = useMediaResolver();
    const sheet = context.book.sheet(context.currentSheetId);
    const items = sheet ? floatingOf(sheet.records('image'), sheet.records('chart')) : [];
    const { activeObject } = context;
    const [ringLayer, setRingLayer] = useState<HTMLDivElement | null>(null);

    // The menu acts on the object it opened on, which it selects, so Cut and Copy reach the Workbook's listener.
    const contextMenu = useContextMenu<FloatingRecordItem>();
    const select = (item: FloatingRecordItem) =>
        setContext((ctx) => selectFloatingObject(ctx, { kind: item.kind, id: item.id }));
    const longPress = useLongPress<FloatingRecordItem>((item, x, y) => {
        select(item);
        contextMenu.openAt(item, x, y);
    });

    useZOrderHotkeys(context.allowEdit && activeObject != null, (op) => {
        if (activeObject) setContext((ctx, apply) => reorderFloatingObject(ctx, apply, activeObject, op));
    });

    const menuItem = contextMenu.item;
    // A chart that draws #REF! or too much data has no item, and no Download image.
    const menuChart = menuItem?.kind === 'chart' ? sheetChartClipboardItem(context, menuItem.object) : null;

    return (
        <div id="sheet-floating-objects">
            {items.map((item) => (
                <FloatingObjectFrame
                    key={item.id}
                    item={item}
                    active={activeObject?.kind === item.kind && activeObject.id === item.id}
                    ringLayer={ringLayer}
                    longPress={longPress.bind(item)}
                    onContextMenu={(e) => {
                        select(item);
                        contextMenu.handleContextMenu(e, item);
                    }}
                >
                    {(box) =>
                        item.kind === 'image' ? (
                            <ImageContent image={item.object} />
                        ) : (
                            <ChartContent id={item.id} chart={item.object} box={box} />
                        )
                    }
                </FloatingObjectFrame>
            ))}
            <div ref={setRingLayer} />
            <ObjectContextMenu
                contextMenu={contextMenu}
                canEdit={context.allowEdit}
                imagePath={menuItem?.kind === 'image' ? resolveMediaPath(menuItem.object.mediaName) : undefined}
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
