// The server side of the index app's prerender: renders one route to HTML, with TanStack Router's dehydration
// <script> beside it, so the browser hydrates the matched tree in place instead of mounting a second copy. The
// prerender script loads it through Vite and hands in what the server has no DOM to read, such as the page's own
// article body and whether it renders the demo's landing page.

import { createMemoryHistory } from '@tanstack/react-router';
import { attachRouterServerSsrUtils, RouterServer } from '@tanstack/react-router/ssr/server';
import { setPrerenderedDemo } from '@workspace/lib/public';
import { renderToString } from 'react-dom/server';
import type { PageArticle } from './content/manifest';
import { setPrerenderBody } from './content/manifest';
import { createAppRouter } from './router';

export async function render(
    url: string,
    article: PageArticle | null,
    demo: boolean,
): Promise<{ appHtml: string; dehydrationHtml: string }> {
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
    const appHtml = renderToString(<RouterServer router={router} />);
    // setRenderFinished flushes the buffered scripts on a microtask, so takeBufferedHtml is empty until one passes.
    serverSsr.setRenderFinished();
    await Promise.resolve();
    const dehydrationHtml = serverSsr.takeBufferedHtml() ?? '';
    serverSsr.cleanup();
    return { appHtml, dehydrationHtml };
}
