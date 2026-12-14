# Proposal: All open comments assigned to me, across documents

One list of every open comment assigned to you, and later of every place you are mentioned, without opening each document. Today the assignee sits inside each document's own `comments.db`, and only an open document counts its own (`useAssignedCommentCount`, `packages/lib/src/core/comments/hooks/use-assigned-comment-count.ts`).

**Status:** not built. [ROADMAP.md](../ROADMAP.md#comments-and-chat) has its row. The table (a migration) and the list route need the owner's yes right before they are built. How comments work is in [COMMENTS.md](../COMMENTS.md).

## The design

A table `assigned_to_me` in the assignee's own Home holds one row per assignment: the document's owner and id, the thread, whether it is open, when it was assigned, and the document's title at that moment. `propagateAssignment` (`apps/api/src/lib/drive/assignment-propagation.ts`) writes it in the step that already reaches that Home for the notification.

The truth stays in the document. The list is one query in your own Home, newest first, and opens no document.

## What it costs

- The row has to follow a resolve, a reopen, a new assignee, a delete, the trash and access taken away. Each is one message through the home relay.
- The list shows the title and a link. The comment's text needs the document to open.
- A copy or a restore writes no rows, so the table can drift, and a rebuild has to read every document you can reach.
- A guest's rows go when their Home is cleaned up.

## Mentions

Outside its own thread a mention lives only in the person's notifications, which are purged, so a mentions view needs a source first. The same table can hold it, written at each post for everyone the message names.
