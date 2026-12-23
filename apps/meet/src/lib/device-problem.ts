// Says in words why a microphone, a camera or a shared screen did not start, such as a permission the browser refused.
// "Ready to join?" and the call itself show it, and neither stops for it.

import { MediaDeviceFailure } from 'livekit-client';

export function deviceProblemOf(device: string, error: unknown): string | undefined {
    const failure = MediaDeviceFailure.getFailure(error);
    // Closing the browser's own picker of a screen is no problem.
    if (device === 'screen' && failure === MediaDeviceFailure.PermissionDenied) return undefined;
    if (device === 'screen' && failure === MediaDeviceFailure.DeviceInUse) {
        return "Your computer doesn't let this browser record the screen. Allow it in the computer's privacy settings.";
    }
    if (failure === MediaDeviceFailure.PermissionDenied) return `Your browser blocks the ${device} for this page.`;
    if (failure === MediaDeviceFailure.NotFound) return `No ${device} was found.`;
    if (failure === MediaDeviceFailure.DeviceInUse) return `Another program is using the ${device}.`;
    return `The ${device} did not start: ${messageOf(error)}`;
}

export function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : 'Something went wrong';
}
