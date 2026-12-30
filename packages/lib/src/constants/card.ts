// The look of a card's description, one class string for the tile the apps draw and the card in the API's board preview:
// small muted text, cut off at six lines. The text fades out over the sixth line, at a fixed height, so a description
// that isn't cut off doesn't fade.

export const CARD_DESCRIPTION_CLASS =
    'pointer-events-none mt-1 max-h-24 overflow-hidden text-xs opacity-70 [&>*+*]:mt-1.5 [mask-image:linear-gradient(to_bottom,black_5rem,transparent_6rem)]';
