// What stands in an image's box while it has no picture to show, such as a figure in a doc or an image on a sheet whose
// upload is still on its way: a gray box with a loader once the wait lasts, or a crossed-out picture when the image is
// gone.

import { ImageOff } from 'lucide-react';
import { EigenLoader } from '../braket/eigen-loader';

type ImagePlaceholderProps = {
    missing: boolean;
};

export function ImagePlaceholder({ missing }: ImagePlaceholderProps) {
    return (
        <div className="flex items-center justify-center w-full h-full bg-muted rounded-sm text-2xl">
            {missing ? (
                <ImageOff role="img" aria-label="Image not found" className="h-6 w-6 text-muted-foreground" />
            ) : (
                <EigenLoader className="eigen-late" />
            )}
        </div>
    );
}
