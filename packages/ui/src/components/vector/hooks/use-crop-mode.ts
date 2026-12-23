// Crop mode on the canvas: which picture is being cropped, and what its drags and arrow keys store. The host keeps the
// picture's id beside the selection, because the properties panel starts and ends the mode too. The mode lasts while
// that picture is the one selected and drawn, so a change of selection or slide or a peer's delete ends it. A drag
// previews in the canvas's own previews, and each drop is one write and one undo step.

import { useMediaResolver } from '@workspace/lib/drive';
import type {
    Box,
    CropChange,
    CropDraft,
    ImageCrop,
    VectorElement,
    VectorElementPatch,
    VectorImageElement,
} from '@workspace/lib/vector';
import { applyCropChange, drawnCrop, serializeCrop } from '@workspace/lib/vector';
import { sealed } from '@workspace/ui/components/properties-panel';
import { useEffect } from 'react';
import type * as Y from 'yjs';
import { useImageSizes } from '../../../hooks/use-image-sizes';
import { elementBox } from '../tools/boxes';
import type { VectorTool } from './use-tool';

// A gesture's local box, and for a crop its other fields.
export type ElementPreview = Box & Partial<Pick<VectorImageElement, 'crop' | 'objectFit'>>;

type CropModeParams = {
    croppingId: string | null;
    setCroppingId: (id: string | null) => void;
    canEdit: boolean;
    selectedElements: readonly VectorElement[];
    setSelectedIds: (ids: string[]) => void;
    tool: VectorTool;
    setTool: (tool: VectorTool) => void;
    setPreviews: (previews: Record<string, ElementPreview>) => void;
    updateElement: (id: string, fields: VectorElementPatch) => void;
    undoManager: Y.UndoManager | null;
};

type CropMode = {
    cropping: boolean;
    // Whether the picture is drawn, so it can be cropped, at once or as soon as its size is known.
    startCrop: (el: VectorImageElement) => boolean;
    endCrop: () => void;
    // What the overlay shows of the picture as rendered, preview included.
    cropDraftOf: (el: VectorElement) => (CropDraft & { src: string; flipH: boolean; flipV: boolean }) | null;
    // The picture's fields after an arrow key moved it under its frame.
    nudgeCrop: (dx: number, dy: number) => VectorElementPatch;
    onCropTransform: (change: CropChange, start: CropDraft) => void;
    onCropCommit: (change: CropChange, start: CropDraft) => void;
};

export function useCropMode({
    croppingId,
    setCroppingId,
    canEdit,
    selectedElements,
    setSelectedIds,
    tool,
    setTool,
    setPreviews,
    updateElement,
    undoManager,
}: CropModeParams): CropMode {
    const { resolveMediaUrl } = useMediaResolver();
    const sole = canEdit && selectedElements.length === 1 ? selectedElements[0] : undefined;
    const picture = sole?.type === 'image' && sole.id === croppingId ? sole : undefined;
    const src = picture && resolveMediaUrl(picture.mediaName);
    const size = useImageSizes(src ? [src] : []).get(src ?? '');
    const crop = picture && src ? drawnCrop(picture, size) : null;

    const ended = croppingId !== null && !src;
    useEffect(() => {
        if (ended) setCroppingId(null);
    }, [ended, setCroppingId]);
    // The panel can start the mode while another tool is picked. A tool picked later ends it.
    useEffect(() => {
        if (croppingId !== null) setTool('select');
    }, [croppingId, setTool]);
    useEffect(() => {
        if (tool !== 'select') setCroppingId(null);
    }, [tool, setCroppingId]);

    return {
        cropping: crop !== null,
        startCrop: (el) => {
            if (!resolveMediaUrl(el.mediaName)) return false;
            setSelectedIds([el.id]);
            setCroppingId(el.id);
            return true;
        },
        endCrop: () => setCroppingId(null),
        cropDraftOf: (el) => {
            if (!src || el.type !== 'image') return null;
            const shown = drawnCrop(el, size);
            return shown && { frame: elementBox(el), crop: shown, src, flipH: el.flipH, flipV: el.flipV };
        },
        nudgeCrop: (dx, dy) => {
            if (!picture || !crop) return {};
            const start = { frame: elementBox(picture), crop };
            return cropFields(applyCropChange(start, { kind: 'photo', dx, dy }, picture).crop);
        },
        onCropTransform: (change, start) => {
            if (!picture) return;
            const next = applyCropChange(start, change, picture);
            setPreviews({ [picture.id]: { ...next.frame, ...cropFields(next.crop) } });
        },
        onCropCommit: (change, start) => {
            if (!picture) return;
            const { frame, crop: cut } = applyCropChange(start, change, picture);
            // Only what the drag changed, so a photo drag never writes a stale box over a peer's move.
            const fields: VectorElementPatch = {};
            if (serializeCrop(cut) !== serializeCrop(start.crop)) Object.assign(fields, cropFields(cut));
            if (frame.x !== start.frame.x) fields.x = frame.x;
            if (frame.y !== start.frame.y) fields.y = frame.y;
            if (frame.width !== start.frame.width) fields.width = frame.width;
            if (frame.height !== start.frame.height) fields.height = frame.height;
            if (Object.keys(fields).length) sealed(undoManager, () => updateElement(picture.id, fields));
        },
    };
}

// applyCropChange stays in the stored bounds, so a crop that is refused can't come from it.
function cropFields(crop: ImageCrop): { crop: string; objectFit: 'fill' } {
    return { crop: serializeCrop(crop) ?? '', objectFit: 'fill' };
}
