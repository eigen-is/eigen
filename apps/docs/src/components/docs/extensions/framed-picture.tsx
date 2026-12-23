// A Docs picture at its stored width and height, cropped, mirrored or stretched as the figure stores it. The figure's
// node view draws a cropped picture through it, and the image panel its thumbnail, so both show the same part.

import type { FigureAttrs } from '@workspace/lib/docs/eigendoc';
import { figurePictureStyle } from '@workspace/lib/docs/eigendoc';
import type { ComponentProps } from 'react';

type FramedPictureProps = Omit<ComponentProps<'img'>, 'width' | 'height' | 'style'> & {
    figure: FigureAttrs;
    width: number;
    height: number;
};

export function FramedPicture({ figure, width, height, alt, ...img }: FramedPictureProps) {
    const { flip, place } = figurePictureStyle(figure);
    return (
        <span className="figure-crop" style={flip}>
            {/* It gives the frame its size: a narrow column shrinks an SVG as it does a picture, its ratio kept. */}
            <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" />
            <img {...img} alt={alt} style={place} />
        </span>
    );
}
