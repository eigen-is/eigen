// Meet's entry point. It builds the router over Meet's route tree under /meet and mounts it inside EigenApp. A call
// window, which has a place in its path, runs without Eigen's event stream; Meet's start page is a page like any other.

import { createEigenAppRouter, mountEigenApp } from '@workspace/ui/lib/eigenAppRouter';
import { routeTree } from './routeTree.gen';

import '@workspace/ui/app.css';
import './../css/globals.css';

const router = createEigenAppRouter({ routeTree, basepath: '/meet' });

declare module '@tanstack/react-router' {
    interface Register {
        router: typeof router;
    }
}

// /meet/<ownerId>/<meetingId> or /meet/<ownerId>/<mountId>/<pathId>
const isCallWindow = window.location.pathname.split('/').filter(Boolean).length >= 3;

mountEigenApp(router, { eventStream: !isCallWindow });
