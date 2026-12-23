// What a floating image draws: its file through the document's media resolver, or a placeholder while it uploads and
// once it is gone. A crop places the whole picture around the frame that clips it, and a flip mirrors what shows; the
// frame around this turns. The resolver's own context renders it when the media listing changes.

import { useMediaResolver } from '@workspace/lib/drive';
import type { ImageRecord } from '@workspace/lib/sheets/ops';
import { cropCss, parseCrop } from '@workspace/lib/vector';
import { ImagePlaceholder } from '@workspace/ui/components/media';

// draggable={false}: the browser's own image drag would take the pointer from the frame's move.
export function ImageContent({ image }: { image: Readonly<ImageRecord> }) {
    const { resolveMediaUrl, isMediaMissing } = useMediaResolver();
    const url = resolveMediaUrl(image.mediaName);
    if (!url) return <ImagePlaceholder missing={isMediaMissing(image.mediaName)} />;
    const { flipH, flipV } = image;
    const crop = parseCrop(image.crop);
    return (
        <div
            className="relative size-full overflow-hidden"
            style={{ transform: flipH || flipV ? `scale(${flipH ? -1 : 1}, ${flipV ? -1 : 1})` : undefined }}
        >
            <img
                src={url}
                alt=""
                draggable={false}
                decoding="async"
                className={crop ? 'absolute max-w-none' : 'block size-full'}
                style={crop ? cropCss(crop) : undefined}
            />
        </div>
    );
}
