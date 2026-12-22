// A document shared in a call opens in a frame inside Meet's page. The frame's name tells the page in it so before it
// draws anything, and stays when the frame moves on to another document.

export const CALL_FRAME_NAME = 'eigen-call-document';

export function isFramedInCall(): boolean {
    return window.parent !== window && window.name === CALL_FRAME_NAME;
}
