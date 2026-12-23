// The empty window an app opens with until it knows who is signed in, which EigenApp hands the auth provider. A loader
// joins it only when that takes long enough to notice, so a quick open goes straight to the app.

import { EigenLoader } from '../../braket/eigen-loader';

export function LoadingScreen() {
    return (
        <div className="fixed inset-0 flex items-center justify-center bg-background">
            <EigenLoader className="eigen-late" />
        </div>
    );
}
