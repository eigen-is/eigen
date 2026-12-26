# Proposal: follow someone in a document shared in a call

**Status:** not built. Following someone from the pictures in the top bar works in all five editors, and [COLLAB.md](../COLLAB.md#a-view-is-shared-as-a-place-in-the-document-never-as-pixels) describes it. What is left is the part in a call, which is S–M and lands with calls.

## In a call

The owner asked for this on 24 December 2026. It waits for calls ([PROPOSAL_VIDEO_CALLS.md](PROPOSAL_VIDEO_CALLS.md)), where the shared document is a frame inside Meet's page, without a top bar of its own. Meet's top bar stands above it and shows the same pictures.

**The page and the frame send each other two messages** with the browser's `postMessage`. That works across addresses too, but Eigen's apps share one, so each side can check who sent a message. No server is involved.

- **From the document to Meet:** who is in this document, and whom you follow, at each change, and an empty list when it closes.
- **From Meet to the document:** follow this person, or nobody.

In the frame, `AppShell` passes the people on to Meet where it would draw its top bar. Meet puts them in its own `LayoutContext`, so its top bar needs no code of its own. Each side checks that a message comes from its own address and from the other window. The following itself stays in the document.

**When someone shares a document, everyone else follows them from the start,** also people who join later. The document says "Waiting for Anna" until she is in it, for up to 30 seconds. Once you scroll, click or type in the document you are on your own, and nothing starts it again until the next document is shared. The call remembers only the name of the person who shares, and two people can have the same one, so it has to keep their reference instead. That is a change in what the call's API answers, not a new route.

**The … menu on a face gets "Follow in the document",** and "Stop following" while you do. It is there only for someone who has the shared document open, and never on your own face. A colleague's face carries the user id the document knows them by. A guest's doesn't, on purpose, so you follow a guest from the top bar.

The same line can later tell Meet that the document has edits which aren't saved yet, so that ending a share can ask first.

**In development** each app has a port of its own, where the frame of a call is refused, so trying this needs all apps on one address.
