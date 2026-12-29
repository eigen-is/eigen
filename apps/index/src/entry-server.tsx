// The server side of the index app's prerender: renders one route into its page and adds TanStack Router's dehydration
// <script>, so the browser hydrates the matched tree in place instead of mounting a second copy.
// The prerender script loads it through Vite and hands in what the server has no DOM to read, such as the page's own
// article body and whether it renders the demo's landing page.

import { createMemoryHistory } from '@tanstack/react-router';
import {
    attachRouterServerSsrUtils,
    RouterServer,
    transformHtmlStringWithRouter,
} from '@tanstack/react-router/ssr/server';
import { setPrerenderedDemo } from '@workspace/lib/public';
import { renderToString } from 'react-dom/server';
import type { PageArticle } from './content/manifest';
import { setPrerenderBody } from './content/manifest';
import { createAppRouter } from './router';

// `toPage` puts the route's markup in its page. The router writes the doctype before that, and its script after it.
export async function render(
    url: string,
    article: PageArticle | null,
    demo: boolean,
    toPage: (appHtml: string) => string,
): Promise<string> {
    setPrerenderBody(article);
    setPrerenderedDemo(demo);
    const router = createAppRouter(createMemoryHistory({ initialEntries: [url] }));
    // This app has no SSR route-asset manifest, and dehydrate reads one only when it is given.
    attachRouterServerSsrUtils({ router, manifest: undefined });
    const { serverSsr } = router;
    if (!serverSsr) throw new Error('attachRouterServerSsrUtils did not attach serverSsr');
    await router.load();
    // Dehydrating before the render queues the matches, so the render emits the Suspense boundary the client expects.
    await serverSsr.dehydrate();
    // It cleans up the router too.
    return transformHtmlStringWithRouter(router, toPage(renderToString(<RouterServer router={router} />)));
}
