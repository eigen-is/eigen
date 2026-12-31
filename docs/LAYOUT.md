# Layout

> **TLDR:** The shared frame every Eigen app draws its pages in, and the conventions that make the apps feel like one product: menus, lists, focus, keys, layering and where a click opens. Every app is `EigenApp` (the providers) around `AppShell` (topbar, sidebar, content), and every page is a `ColumnLayout` of `Column`s. The shell lives in `packages/ui/src/components/layout/`, Drive's file UI in `packages/ui/src/components/drive/`.

An app composes the shared pieces in `packages/ui`, with their logic in `packages/lib`, instead of laying out its own, so a fix to the shell reaches every app at once and a user finds things in the same place everywhere. Read the sections before you add a page, a list, a menu or a shortcut. Phones and touch screens add their own rules on top ([MOBILE.md](MOBILE.md)).

The things that surprise people: on a phone only one column renders and the sidebar is a column, not an overlay ([§ On a phone](#on-a-phone-only-the-mobilecolumn-renders)); every context and ⋮ menu draws its rows in one order, a destructive row last and red ([§ Menus](#menus-draw-their-rows-in-one-order)); app code sets no z-index ([§ z-index](#one-z-index-scale-and-app-code-sets-none)); buttons navigate in the same tab while links inside content open a new one ([§ Buttons](#buttons-navigate-here-links-in-content-open-a-new-tab)); and every document-level keymap stands down while a dialog is open ([§ Keymaps](#document-keymaps-stand-down-while-a-dialog-is-open)).

## Every app is `EigenApp` around `AppShell`

`EigenApp` (`layout/app/eigen-app.tsx`) holds the providers every app shares: hotkeys, query client, auth, theme, SSE, uploads, the quick-look overlay and the command palette. `AppShell` (`layout/app/app-shell.tsx`) draws the topbar, the sidebar and `<main>`, and for an open document the pictures of the people in it and the bar of Follow, both from what the editor hands to the layout context ([COLLAB.md](COLLAB.md#the-top-bar-shows-each-person-once-whatever-their-tabs)). A new app wraps its `__root.tsx` in `AppShell` and makes `_auth.tsx` a `createAuthRouteOptions` route. That guard hands the signed-in user to every child route's context, so an `_auth` page reads `Route.useRouteContext().user`, never `useAuth().user!`, and a shared view it renders takes the user's id as a prop.

Every app needs the session and the server's config (`GET /p/config`) before it can draw, so its page asks for both beside its scripts: `preloadPlugin` in `vite.shared.config.ts` puts a preload link for each in every built page but the website's, and `EigenApp` starts the config query as it mounts. Chrome and Firefox hand the preload to the app's own request, so the server sees one request each. That holds only while the two match in URL and credentials, which `preload.test.ts` (`apps/index`) and `eigen-app-boot.test.ts` (`packages/ui`) pin. Safari reuses no fetch preload in any form, so there the two small reads run twice, nothing comes sooner, and its console warns about both. The plugin preloads the interface's font too ([TYPOGRAPHY.md](TYPOGRAPHY.md#four-families-ship-with-the-app)). Dev has no preload links: there the scripts take seconds, and Chrome warns about a preload nothing has used yet.

A page a public link opens sits outside `_auth`, because a visitor with no login must reach it: the five editor routes (`doc.…`, `sheet.…`, `slide.…`, `vector.…`, `board.…`) and Drive's `fs.…`, `shared.$to` and `edit.…`, under the same URLs. Seven of them run `guardLinkRoute` (`layout/pages/auth-route.tsx`) in `beforeLoad`, on the way into the route only (a first load or a reload), not on a search change or a move to another item of the same route: with a user it does nothing, and without one it asks the permissions route for the item the URL names and sends the visitor to `/login`, with the page as the way back, when the link does not open it. Inside a route the API refuses what the link does not open: an editor shows `RequestAccessView`, which sends a person with no login to the login page, and Drive's `shared.$to` shows an empty read-only list for a private `pid`. Drive's `edit` route sends a visitor to the file's `shared` page, which guards it. Such a page reads the user from `useAuth()`, where `null` means a visitor, so the shell and the shared hooks draw the read-only view ([ACL.md § A public link opens a path to anyone without a login](ACL.md#a-public-link-opens-a-path-to-anyone-without-a-login)).

The marketing routes in `apps/index` use `AppShell` without `EigenApp`, so `PaletteRunner` renders nothing when the palette provider is missing, and nothing for a signed-out visitor. The palette itself is [COMMAND-PALETTE.md](COMMAND-PALETTE.md).

## Every page is a `ColumnLayout` of `Column`s with the toolbar as a prop

The toolbar is the `toolbar` prop of a `Column`, never part of the page content. `Column` draws it in the `app-toolbar` bar, so every page has the same toolbar height and the phone's back has one home.

```tsx
<ColumnLayout mobileColumn={contactId ? 'detail' : 'list'}>
    <Column id="list" width="list" onBack="sidebar" toolbar={<ListToolbar />}>…</Column>
    <Column id="detail" width="flex" onBack={handleBackToList} toolbar={<DetailToolbar />}>…</Column>
</ColumnLayout>
```

A list whose items open a detail is `ListDetailLayout`, as on the contacts, admin users, teams and waitlist pages. The page passes `detail` only while its URL names a selection, so with nothing selected the list fills the page. The detail is a `flex` `DetailColumn` beside the `list` column, so its X, Esc and phone back close it, and the page opens and closes it through `useDetailHistory` over its own search param (`?contactId=`, `?userId=`, `?teamId=`, `?entryId=`), keeping every other param. The detail draws in the column's own body (`app-detail-body`), which scrolls and pads it as Drive's, so a detail sets no gutter, height or overflow of its own.

Mail's page is a `ListDetailLayout` too, which `useMailDetail` opens and closes over `?mailId=` and `?mode=compose`. Its virtualized list scrolls itself inside the list's body, and its reader and composer fill the detail's body themselves (`fillDetail`), so the column neither scrolls nor pads them ([MAIL.md](MAIL.md#the-open-message-and-the-composer-share-one-detail-column)).

Drive's `DriveLayout` draws its `DriveDetail` as a `detail` column beside the `flex` list, with Watch, Share and the item's ⋮ in the bar and Open under the name. Every Drive listing and the editor apps' file lists open and close it through `useDetailHistory` in `useDriveListRoute`, so an arrow key's next row replaces the entry like a click on another row, and a delete closes it only when the open item went. The detail draws the listing's own row until the item's own answer (`usePathInfo`) is there, so it never blanks between two rows. Each item gets a column of its own, keyed by its id, so it opens at its top and with its sharing list folded. A listing of many owners writes `?pid=&uid=&mid=` through `selectInSearch`; the folder page, whose URL names the owner and mount, writes `?pid=` alone.

## A column's width is its role on the page

**A `Column`'s `width` names what the column is, never a size: `flex` for the main, or `sidebar`, `list`, `detail` or `panel` for a column beside it.** `sidebar` is navigation, the app's sidebar and the Docs outline. `list` is a list beside its detail, such as Mail's. `detail` is the one thing the user opened, such as a file in Drive, an event in the calendar or a comment thread. `panel` is the tool beside a document: the properties panel, and the comments and activity lists that take turns with it in the right slot and so keep its width.

Each role is a class, `app-main`, `app-sidebar`, `app-list`, `app-detail` and `app-panel`, in `packages/ui/src/styles/layout.css`, beside the classes of the bars (`app-topbar`, `app-toolbar`, `app-statusbar`), the dialogs and the gutters. A size is a CSS variable there, so a person changes the layout in one file or tries it in the browser's inspector, and no page writes its own tablet branch. An element that takes a class drops the utility it replaces, since the utility wins ([below](#a-tailwind-utility-wins-over-a-class-of-ours)). An element that is not a `Column`, such as `PropertiesPanel` or `SidebarContainer`, takes the same class. The side columns' classes set a width and nothing else, because the probes Docs measures and the two levels of the comments column carry them too, and a fill or a line would be drawn there as well.

**If changing one place means the others must change too, give it a name; otherwise leave the utilities.** Two elements that are both `flex items-center gap-2` have nothing to do with each other, and one class for them would tie them together. What the places share picks the kind of name:

| Shared | Goes in | Such as |
|---|---|---|
| the same elements or behaviour | a component | `PropertySection`, a panel's group with its title |
| the look of one named part, drawn by different elements | a class | `app-toolbar`, which a `Column`, a panel's title and the sheet's menu bar take |
| a number | a variable | `--app-panel-w`, `--app-dialog-p` |
| nothing: how one element arranges its own content or sits among its neighbours | utilities | `justify-between` beside `app-toolbar` |

A class holds only what every one of its users has, and an element sets a property its class sets only where it differs on purpose, such as the card dialog's bar, which has no line (`border-b-0`), or the sidebar's rail on a tablet (`w-16`).

A `panel` is 320, and 400 from 2048 wide, where it is as wide as a `detail` (the owner, 15 Dec 2026). Below that Slides, which always shows one, needs the room for the slide. On a tablet a `panel` is 256 and `list` and `detail` step down, so a 1024 tablet keeps a 640 main beside the sidebar's rail. On a phone every side column fills the screen. The stylesheet's phone and tablet breakpoints are the ranges of `useIsMobile` and `useIsTablet`, which a test holds together. They match a screen only: paper is narrower than the phone breakpoint, so a desktop's page would otherwise print with its sidebar as wide as the sheet. The calendar sets `--app-detail-w` in its own stylesheet to the tablet's width at every size, because its grid needs the room more than one event does. The sidebar's 64px tablet rail is a mode of the sidebar, not a role.

JS reads a size only where it computes with one. `layoutPx` (`packages/ui/src/lib/layout-px.ts`) answers a variable in px, for an event such as the comments column saying how far it is about to grow. A layout that has to follow a width measures an element that carries the class, as the Docs overlay does ([DOCS.md](DOCS.md#the-page-keeps-its-width-and-slides-then-scales-clear-of-a-panel)). The rest is CSS, such as the find bar, which stands left of the right slot by the slot's role ([IN_DOCUMENT_SEARCH.md](IN_DOCUMENT_SEARCH.md)).

What holds the right slot beside a document or a board has a line at its left, whatever its width: the properties panel, the comments list, a thread and the activity all take the `app-right-slot` class, a `DetailColumn` through its `rightSlot` prop (the owner, 15 Dec 2026). Any other detail column, such as Drive's, a list's or the calendar's event, has none: the space between two columns and the toolbar above them part them. The Docs outline, at the other side, draws its own `border-r`. A `Column`'s bar draws only its bottom edge.

Slides' slide rail is the one side column with its own width: 208 (`w-52`), and 256 from 1920 wide. Its thumbnails read no better wider, so the slide keeps the room.

## A Tailwind utility wins over a class of ours

**Every `eigen-*` and `app-*` class of the shared stylesheet is in `@layer components`, so a Tailwind utility on the same element always wins.** They are in `globals.css` and `layout.css` (`packages/ui/src/styles/`), and a test fails when one of their rules is outside that layer. Between two of our classes the more exact selector wins, then the later rule, so the order in the file counts: `eigen-block` comes after the search ring, and a ring's variant after the ring. A class that has to change the look of a component, as `eigen-settings-rows` does with a `Field`, can only change what that component sets with a class. So the `Field`'s gap, direction and hint margin are the `eigen-field` classes and not utilities.

What is outside that layer, each for a reason:

- **The titles** `eigen-page-title`, `eigen-heading` and `eigen-title` are `@utility`, so a stylesheet can take them with `@apply` ([TYPOGRAPHY.md](TYPOGRAPHY.md)). A utility beside one still wins, because Tailwind writes the plain ones after them.
- **The look of a document**, `eigen-prose.css` and `canvas-text.css`, is in no layer, because the exports embed the same files and read their rules as plain CSS.
- **What hides or shows a page's parts for print**, such as `no-print`, is in no layer, because it has to win over a `flex` on the same element.
- **The stylesheet of one app or of `packages/sheet`** is in no layer, so its rules win over a utility. A class two apps need goes in `globals.css`.

## A detail column opens at the right, under the bar that spans the screen

**A detail column shows one thing the user opened, such as a calendar event or a document's comments, at the right of the page, under the bar that spans the screen.** `DetailColumn` (`layout/app/detail-column.tsx`) draws it. Its bar names a list, never an item: a title over a list, "‹" with the list's name once it drilled into one item, the item's actions, then X. The actions sit at the right, before the X, except in Mail, whose reader and composer fill the bar from the left, the owner's ruling ([MAIL.md](MAIL.md#the-open-message-and-the-composer-share-one-detail-column)). Its width is `detail`, but for three: a `ListDetailLayout`'s is `flex`, as its list is the narrow one, and the comments list and the activity are a `panel`, the properties panel's width. A comment thread keeps that width, but on a tablet, where it grows the column to `detail` ([COMMENTS.md](COMMENTS.md#in-docs-sheets-slides-and-vector-comments-open-in-a-column-the-url-names)).

A detail is opened, closed and linked; a tool is part of its editor. So the sidebar, Slides' rail, a properties panel that follows the selection and the Docs outline are no detail columns: the URL never names them, and a right tool yields its slot while a detail is open. Sheets' rules panel is a tool too, though it is drawn in a `DetailColumn` for its bar and its back: a menu opens it, no URL names it, and it stays mounted under an open comments column ([SHEETS.md](SHEETS.md#one-panel-lists-and-edits-a-sheets-rules)). Comments and activity are details, not tools, because they open from a click and a link names them, as a message or a file does. A Stickies card is the exception that keeps its board's dialog ([STICKIES.md](STICKIES.md#the-board-reuses-the-comment-ui)).

The URL names what is open, so a link and a reload show it. `useDetailHistory` (`packages/ui/src/hooks/use-detail-history.ts`) gives every detail one history rule: an open from closed pushes an entry flagged as its own, a switch to another item replaces, and close goes back over that entry and replaces anywhere else, such as on a link. So X and back do the same, and back after X never reopens the item. The host keeps the item in its URL, and the hook asks only whether one is open, so a host may open with more than its URL holds, such as a Drive row's owner and mount or Mail's compose prefill. X, Esc and back close it. The column hears Esc on `window`, after every `document` listener, so a handler that uses an Esc, such as a canvas deselecting or a list clearing a selection of several rows, calls `preventDefault` and the column closes on the next one.

An open or a close changes only the search, so the router leaves every scroll box where it is: `createEigenAppRouter` restores scroll only when the path changes. TanStack's default puts each box back on every navigation, which would stop a doc's smooth jump to a comment as its thread opens, and jump the doc back to where it stood when the column opened as X goes back. So back between two states of one page restores no scroll either; the page never unmounted, so it has nothing to restore.

A path change opens the new page at its top. TanStack carries a scroll box's offset to the box at the same place on the next page, and pages built from one shell, such as two settings pages, put their boxes there, so Onboarding would open as far down as Settings was. `SettingsPage` and `ListDetailLayout` mark their box with `data-scroll-restoration-id={PAGE_SCROLL_ID}`, a list that scrolls in a box of its own inside one, such as Admin's users table or Mail's list, marks that box with `LIST_SCROLL_ID`, the router's `scrollToTopSelectors` names both, and back puts them where they stood. A detail column's box is not marked: the calendar keeps an open event across a week's path, and its body stays where the user left it.

In an editor the bar that spans the screen is the editor bar. The detail takes the right slot under it and a right tool, such as the properties panel, yields while it is open; a left tool, such as Slides' rail, stays, with one top edge across. Under the bar no bar refolds as a detail opens: the editor bars fold their tool rows by width, so a column that took its width from the bar would fold Docs' formatting row and hide the canvas' shape tools on a laptop the moment a comment opened. The editor never remounts as the column opens, grows or closes, since it holds the document's collab session and undo. On a phone `PhoneDetail` gives the detail the whole screen and hides the main with a class, never a wrapper swap, so an editor or a grid stays mounted, and the bar's "‹" at the left closes it in place of X: "‹" with the title over a list, such as "‹ Comments", the same button a thread's back is (the owner's ruling), and a lone "‹" in a column without a title. Docs keeps its own `hidden` wrapper instead, which its outline pane shares. Sheets draws its bar inside the `Workbook`, so its right slot is the workbook's own `rightSlot`, under the menu bar and beside the formula bar, the grid and the tabs ([SHEETS.md](SHEETS.md)). Docs is the one editor whose right slot is an overlay rather than a sibling: the column lies over the page's right margin, never its text, and the page moves only as far as it must ([DOCS.md](DOCS.md#the-page-keeps-its-width-and-slides-then-scales-clear-of-a-panel)).

## In a detail's body, an action sits on the row it changes

**In Admin's user detail the view shows the account's state, and Edit opens those rows as a form with each action beside the state it changes; an action with no such row is a `SettingRow` in a group of its own, and one that loses data or access sits in the `DangerZone` at the foot.** The form holds the Role select, Allow SSO on the Single sign-on row, Remove 2FA on the Two-factor row and Reactivate beside the Deactivated date, its rows in the view's order. The role waits for the form's Save, since a slip there grants or takes away admin rights; the other three ask first and act at once, like Send test mail on a draft page ([FORMS.md](FORMS.md#a-typed-field-waits-for-save-a-single-control-saves-at-once)). Edit shows only while one of them can change something. Reset password and Sign out everywhere are rows under Sign-in, and Deactivate and Delete user are each a row of the Danger zone, a line on what it does beside its red button. A labelled button says what it does, where an icon in the bar would leave it to a tooltip, and the state it changes is in sight as you press it. The team and SSO provider details end in the same Danger zone, with Delete team and Delete provider. The SSO provider keeps Change client secret in its bar, and the waitlist detail keeps Accept and Reject there.

## A properties panel's sections come in one order

Every properties panel, in Vector, Slides, Docs and Sheets, writes its sections in one order: geometry (Transform, Layout), content (Text, Spacing, Image), paint (Fill, Color, Background, Stroke, Border, Shape, Arrowheads, Sketch), appearance, actions (Arrange, Align), then Delete. It is a convention, not a sort: a panel's titles are literals and its guards only filter, so the written order is the drawn order, and the tab order follows what the eye sees. A new section slots into its group, and a group a panel lacks is absent.

## A page to fill in is as wide as an article

`SettingsPage` (`packages/ui/src/components/layout/app/settings-page.tsx`) is the page of every form that has a page of its own: Space's and Admin's settings and a contact's Create and Edit. It puts the page's title above its groups, at the left beside the sidebar (the owner, 14 Dec 2026), as wide as the website's articles: the `app-reading` class, whose `--app-reading-w` (`layout.css`) the website's grid takes too. `ListDetailLayout` keeps a detail that scrolls in its column, such as a user's, to the same width. The page has no bar, but on a phone, whose back arrow opens the sidebar or runs the page's `onBack`. The titles are the shared classes of [TYPOGRAPHY.md](TYPOGRAPHY.md#every-title-is-one-of-five-classes).

The form of a person starts with `PersonSection` (`packages/ui/src/components/user/person-section.tsx`): the picture in the middle, then the group Basic information with the first and last name side by side. Personal info in Space and a contact's form both use it, and a contact's form adds its own fields to that group.

## A settings page is groups under thick lines

A page of settings in Admin or Space, a contact's edit form and the detail of a user, a team or a sign-in provider in Admin are `SettingsSection`s (`packages/ui/src/components/layout/app/settings-section.tsx`): a 2px line in the text color, a title in `eigen-title` under it, at most one sentence on the whole group, and its fields. The line alone separates groups, so no `Separator` stands between them, and no group gets a box or a fill: one Save can end a page of several groups, which a box would hide, and grey already marks a selected or hovered row (the owner, 14 Dec 2026). A page with one group has no title on it, since the page's own title names it already. A button that acts on the whole group, such as Edit or Add, is an outline button at the right of its title. The `DangerZone` is the same group in red. A switch gets no group of its own with a title that repeats its label: it joins the group it belongs to, as Guest access' three settings share one. One on/off setting is a `SwitchRow`, never a checkbox. Every hint is 14px grey.

A remark for the reader is a plain grey sentence, never a colored box, with one exception: the line in Mail that says the away reply is on is tinted in the app's soft color, since the reply runs on until someone notices it. An `Alert` is for something the reader loses if they miss it, such as recovery codes that show once. A field's placeholder never repeats its label.

A fact in Admin, such as a user's role, a team's address or the server's version, is a `DetailRow` in `DetailRows`: its name grey at the left and its state right beside it, never at the far edge, where the eye loses the line. A value nobody can change is a fact, not a disabled box. One that someone pastes elsewhere, such as a server address, is a `CopyInput`: one line of text on a grey fill without a border, cut off with an ellipsis, and a button that copies the whole. Fields and facts have no lines between them. A list of things does, above each row and under the last (`DetailList`): a team's members and mounts, and every list of backups. A list with nothing in it is one grey sentence.

## In Space and Admin a setting is a row

**A field of a settings page is a row: its label and hint left, its control right.** A person's form, Personal info and a contact's, is the exception: it stacks its fields, two side by side. A box fills a 20rem column, or all but a 12rem name column with `wideControls`, for the long addresses on Integrations; a switch, a button and a picture stand at the right edge. The page puts its fields in `SettingsRows` (`packages/ui/src/components/layout/app/settings-rows.tsx`) and changes nothing else: `TextField`, `SelectField`, `CopyInput` and `SwitchRow` are rows inside it and stacked everywhere else. A control none of them draws, such as a picture or a button, goes in a `SettingRow`. Only what needs the whole width stays outside the rows: a table, the editor of a signature or an email, a QR code, the recovery codes, the landing page's buttons and the card with an S3 bucket's fields, which would turn into rows inside it. The buttons of a form end the page in a `PageFooter`, which `PageForm` draws by itself.

The rows are CSS, the `eigen-settings-rows` class in `globals.css`, and not a React context, so a dialog opened from a row keeps its own stacked fields. The width of the rows decides, not the screen's (a container query at 36rem), since the sidebar takes its share: below it the control drops under its label and hint, and a switch stays at the right. A new kind of field joins by being a `Field` with a `FieldLabel`, so no page lays out a row by hand.

## Every horizontal inset is the one gutter

**Every list, toolbar, header and pane takes its horizontal inset from `--app-gutter-x`**, through the `app-gutter-x` or `app-gutter` class (`packages/ui/src/styles/layout.css`). So a row, its header and the toolbar above it share one left edge. The gutter widens from the `sm` breakpoint. The navigation sidebar beside the content narrows it with `app-gutter-sidebar`, because its items are padded pills, and the topbar's left block takes the same class so it shares the sidebar's edge. It keeps it on a page without a sidebar, such as an editor or Mail, so the logo stands in one place on every page. A dialog pads with its own `--app-dialog-p` instead.

**What is under a bar starts one `--app-gutter-y` below it**, in a properties panel, the comments list, a thread, the activity, an opened card and every detail column (the owner, 15 Dec 2026). `app-gutter`, `app-section` and `app-detail-body` each bring it, so no body sets a top padding of its own.

The wide gutter is 20px because that clears a macOS overlay scrollbar, which takes no layout width and paints its hover track over a scroller's last 16px or so. A scroller inside a padded parent takes `app-gutter-bleed`: it reaches out by one gutter and pads its content back in. Whatever cancels the gutter, such as a hover fill to the pane's edge, uses the variable (`-mx-(--app-gutter-x)`), never a literal, so it follows the breakpoint.

## On a phone only the `mobileColumn` renders

On a phone ([MOBILE.md](MOBILE.md)) a `ColumnLayout` with a `mobileColumn` renders only the `Column` whose `id` matches, at full width. Without a `mobileColumn`, or outside a `ColumnLayout`, every `Column` renders, which is how an editor mounts a full-width detail column as a sibling. So a `DetailColumn`, such as Stickies' activity, must mount in a `ColumnLayout` that sets none: a wrapped column silently never shows ([COMMENTS.md](COMMENTS.md#on-a-phone-the-column-hides-the-editor-never-unmounts-it)).

`onBack` gives a column the phone's back, a lone "‹" from `BackButton`. **The first column of a page passes `onBack="sidebar"`,** or a phone user has no way back to navigation. The sentinel opens the sidebar as a column and checks `sidebarMode` itself, so a surface without a sidebar never shows a dead back.

**`BackButton` is the one back in a bar: a lone "‹" with the tooltip Back, or "‹" beside the name of where it goes, such as Drive's text editor's "‹ Files".** One glyph for every back, on a phone and a desktop, so the same move never looks two ways.

## The sidebar is a rail on a tablet and a column on a phone

`AppShell`'s `sidebar` prop is a node or a function of `SidebarProps`, whose `condensed` is true on a tablet's rail. A row on the rail hides its label from sight only (`sr-only`), so a screen reader still reads it. A section there shows no title, and its button if it has one. On a phone the sidebar replaces `<main>` as the one visible column, and `<main>` is hidden with CSS rather than unmounted, so an editor keeps its collab state and a list its scroll.

**The colored button at the top of an app's sidebar is also the last one in the bar above its list on a phone**, where the sidebar is a page away: Compose in Mail, Create event in Calendar, Create contact in Contacts, New in Drive and the file apps. Both are `PrimaryActionButton`, in the bar and on the rail `condensed` to its +. The bar leaves it out in a view it can't create in, such as Shared with me or a team's members. Chat has none, because its bar on a phone belongs to the open chat.

The **Recent files** row belongs in the sidebars of Drive and the file apps (Docs, Sheets, Slides, Stickies, Vector) only, because it lists files; Mail, Chat, Calendar and Contacts have none.

**A sidebar row that navigates has the pointed end (`eigen-ket-end`), as it points at what it opens to the right of it.** A label has it too, since it changes the list at the right. A row that only switches something, such as a calendar's checkbox, has none.

A sidebar row is selected by its path alone (`includeSearch: false` in `SidebarItem`), because opening an item in a list adds it to the URL's search, and a match on the search would unselect a filter such as **All stickies** the moment a board is picked. A fullscreen view with only the topbar, such as `RequestAccessView`, calls `setSidebarHidden(true)` from `useLayout()` and restores it on unmount.

## A dialog is wide unless it is small and has nothing to type in

**`DialogContent` takes `size="lg"` (the default) or `size="sm"`, and nothing in between.** Their widths are `app-dialog-lg` and `app-dialog-sm` in `layout.css`. Every dialog with a box you type in is `lg`: a text, number or email input, a chip or search box, or a rich-text field, such as Rename or New label. So is every dialog with a lot to read or pick from, whatever it holds: a list (Keyboard shortcuts), a picker (file, location, import, the palette, New chat) or a card with its thread. Only a small dialog with nothing to type in is `sm`: a confirm, Custom sort or the calendar's "This event / following / all" choice. The Sheets range picker is `sm` because it floats over the grid it picks from, and About and the upload progress box are `sm` status boxes. `ConfirmDialog` passes `sm` itself, and `lg` when its caller passes `size="lg"` for a text that would run past three lines in the narrow box, such as Admin's Deactivate or Delete user; and `FormDialog` is `lg` unless its caller passes `size="sm"`. A middle width makes every new dialog a judgment call, so a form that feels cramped gets a two-column layout inside, not a third size.

**A wide dialog's footer has a line above it and stays in view.** `DialogFooter` in an `lg` dialog runs edge to edge under a top border and sticks to the bottom of the box while the body scrolls; the header has no line under it. A narrow dialog has no lines. The content box says its width as `data-size`, and the footer reads it through the `group/dialog` variant, so no caller passes a class for it. A wide box that holds a footer drops its bottom padding, and the footer's own padding takes its place. The footer has no negative bottom margin: a sticky box is kept inside its parent, so one that hangs 24px below a form's bottom is pushed 24px back up, over the last field. Content that should run edge to edge too, such as a picker's browser, takes `-mx-(--app-dialog-p)` against the box's padding. On a phone the file picker's browser keeps the padding, as the location field's does, so the drive select above its folders doesn't touch the sides.

**There is one footer.** Its right side holds Cancel and the main button, as `DialogFooter`'s children. Its left side holds a tool about the item, such as attach, Upload from device, Back or delete, as its `start`, which `FormDialogForm` fills from `footerStart`. The footer is that one row at every width, its buttons at their normal size, phones included. A footer tool with a text label, such as the Share dialog's Share with team, shows only its icon below the `sm` breakpoint (`max-sm:sr-only` on the label), so the row fits a phone and the label still names the button for a screen reader. A row that is still too wide wraps: the tools stay at the left and the right buttons move to the next line together, at the right, because the footer keeps them in one group. The title sits on the left at every width. How a form in a dialog behaves, its keys, its close with changes and its errors, is [FORMS.md](FORMS.md).

## A dialog never grows to fit what a user typed

`DialogContent` caps its own size and scrolls inside, and its grid track is `minmax(0, 1fr)`, so a long word can't widen the box. Text a user owns still needs `min-w-0 break-words` where it sits in a flex row, or that row overflows the dialog.

## Every yes or no is one `ConfirmDialog`

A question with only a yes and a no, such as Delete calendar, Move to trash or Discard changes, is `ConfirmDialog`, with no wrapper per kind. Its caller writes the whole description as sentences and names its own button; the dialog adds nothing to the text. The title names the action, "Delete calendar", and asks only where the text doesn't, as in "Sign out?". A delete has one wording: "Delete **name**? This cannot be undone.", with one sentence between the two where something else goes or stays (`<>Delete <strong>{name}</strong>? All events in it are deleted too. This cannot be undone.</>`). The last sentence is left out where undo or a version restore brings it back, as for a comment, and a board's column says how long undo can. In Slides and Vector [some deleted comments stay gone](COMMENTS.md#a-delete-strips-the-anchor-and-keeps-the-card), but nothing tells which, so the question doesn't say it. A comment names its kind first, "Delete the comment **title** and its replies?", because its title is often the text it is on or "Cell B2", and "Delete **Cell B2**" would read as if the cell goes. A board's card asks in the same words. No "Are you sure" in front: the question and the red button say that. `destructive` makes the yes red where it loses work or access: delete, trash, empty trash, remove, delete history, leave a share, and a restore that replaces an account's live data. A restore of a document version saves the current state as a version first, so it stays plain.

A question closes at once, its box and its backdrop, while other dialogs fade out (`closesAtOnce` on `DialogContent`). A fading dialog holds the focus until the fade ends, and after an answer people type on at once, so the first letters would be lost. Where the answer closes a form as well, as Discard does, the form still fades and holds the focus until it is gone.

Accepted: a second press right after the answer reaches what is behind the question, where the fade swallowed it for a fifth of a second. So Enter pressed twice on Keep editing also submits the form. Reopen if people save by accident.

## A closing dialog gives the focus back

Radix gives the focus back only to a `DialogTrigger`. A dialog opened from a menu or a key would drop the focus on `<body>` as it closes, and a list's keys would do nothing until a click. `useFocusReturn` (`packages/ui/src/hooks/use-focus-return.ts`) fixes that: `DialogContent` and `FilePreview` call it, and so does any Radix dialog built outside `DialogContent`. It reads what had the focus as the dialog opens, before a field's `autoFocus` moves it.

A menu row that opens a dialog is gone a moment later, so the menu names the target instead and leaves the focus in the dialog. Nothing may take the focus out of an open dialog: its focus trap takes it straight back and selects its field's text, which undoes a selection the dialog set as it opened, such as Rename's name without its extension. A context menu hands the dialog its list through `returnFocusTo`, and a sheet's cell menu the grid through `handFocusReturnTo`. A dropdown menu such as the detail column's ⋮ hands over its trigger with `handFocusReturnTo`, which tells it whether a dialog holds the focus. A bar menu such as File hands over its trigger when the keyboard opened it, and what had the focus before when a pointer did. A row of a closed menu, still on the page while it animates out under the dialog, doesn't let Radix focus the menu as the pointer leaves the row. A test of the bar menu needs a real `Menubar`, whose close differs from a `DropdownMenu`'s.

A dropdown menu that closes with no dialog over it focuses its trigger itself, whatever holds the focus by then. `returnFocusTo` is the wrong call there: it leaves the focus with whatever took it meanwhile, and Drive's list takes it the moment a closing menu leaves the page (`useKeyboardListNavigation`), so New, the avatar and the detail ⋮ would never get it back. A list's context menu and a closing dialog do go through `returnFocusTo`, so in Drive they end on the list.

A target still on the page is never replaced, and an element inside an open dialog never becomes one, so a dialog opened over another can't steal its target. A caller's `onCloseAutoFocus` that calls `preventDefault`, such as the sheet's grid refocus, decides for itself. Something that took the focus as the dialog closed, such as a Rename dialog a palette row opened, keeps it.

A target a save drew anew, such as an event chip that moved to another day, is found again by its `data-focus-key`: the calendar's event buttons carry their occurrence (`occurrenceKey`), so Edit event gives the focus to the chip on its new day. With no element of that key left, such as an event moved out of the shown week, the focus stays on `<body>`, where the calendar's keys still work.

"Discard changes?" gives the focus back itself on Keep editing (`useDiscardChanges`). The press that asked focused the X, or nothing for a click outside, so Radix's return would land there; the form dialog's content reports every focus in its form through the hook's `onFocus`, and Keep editing goes back to the last of those fields, or to the first field once it is gone. While a dialog is open, `useKeyboardListNavigation` takes no focus from `<body>`: Chrome fires `focusout` when the question's focused button leaves the page, and Drive's list would otherwise grab the focus before the dialog returns it.

The returned focus shows a ring only when its target had one as it left (`:focus-visible`). A dropdown menu a pointer opened gives its trigger the focus with `focusVisible: false`, because Radix's plain `focus()` after Escape draws a ring in Chrome, and a hover-revealed ⋮ with a ring stays shown after the pointer leaves.

## A dialog opened by a value keeps it while it closes

A form that shows a value, such as the file whose sharing it changes, still draws it while it fades out, so its owner never clears that value on close. `useDialogValue<T>()` (`packages/ui/src/hooks/use-dialog-value.ts`) holds the open flag and the last value: `openDialog(value)` sets both, `setOpen` is the dialog's `onOpenChange`, and the owner mounts the dialog once `value` is set. An `open` derived from `value !== null` is the bug, because the close then blanks the text, and unmounting the dialog on close skips its fade-out. A question is gone at once, but it uses the same hook: the value it opened with keeps its words the same when the row behind it changes, such as while its save runs.

Accepted: a dialog opened again while it still fades out, within about 200 ms, shows its new title over its old fields, because Radix keeps the content mounted. Every form dialog would need a key and its own focus for it. Reopen if someone meets it in use.

A test reads a dialog that fades out with `holdClosingDialogs` (`packages/ui/src/test/closing-dialog.ts`), which doesn't hold a question. It goes in before the dialog mounts, because Radix reads the content's animation as it mounts.

## One `DriveCapabilities` value gates every Drive action

`DriveLayout` is the file-management UI: `DriveList`, `DriveDetail` and the Drive action runner (`useDriveActionRunner`), which runs each action and owns its dialogs. Each render site declares its whole surface as one `DriveCapabilities` value (presets in `drive-capabilities.ts`). `DRIVE_ACTIONS` (`packages/lib/src/core/drive/drive-actions.ts`) is the one list of Drive actions with each row's label, group and gate. `driveActionsFor` answers which rows apply, and `useDriveActionsFor` drops the guest-denied and mail-only rows, so the row menu, the detail column, the Delete key and the command palette offer the same set. Watch is no row: it shows live state, so the menu and the palette draw it from `useWatchToggle`.

- The fs browser follows the viewer's own access, `browseCapabilities(canWrite, writesByName)`, with `canWrite` the same `SharedDrive.canWrite` the mutations enforce and `writesByName` the per-item check of `useWritesByName`, write held by name as moving and sharing need it ([ACL.md](ACL.md#re-share-prevention)). A read-only folder still previews, downloads, copies out and shares a link, but never renames, duplicates, trashes or converts. In a folder the viewer edits only through "Anyone signed in can edit", an item offers every write except Move to…, Share and Email collaborators, unless its own ACL names the viewer as an editor. A drag onto a folder follows Move to….
- An open document's File menu gates its Drive rows the same way with the editor's `canWrite`: the document stands where the browser's folder stands.
- Rename and Duplicate follow write in the item's folder, not `canMove`, because a name belongs to its folder and a copy lands beside its source. A root item gets neither. An item whose own entry names a viewer outside its owning team gets them only where the view knows the viewer may write in that folder (`canUpload`): the folder browser, and a document's File menu, which asks the server. A flat view doesn't know, and the server mostly refuses. Compress follows the same rule, as its zip lands there too, and needs its items in one folder and at least one that can go in a zip.
- Flat views (mime filters, per-app lists, shared by and with me) spread `.listing`, which has no move, because a flat view has no folder context.
- Shared with me turns `canWrite` off, because its feed carries no per-row permission. Delete stays on: it leaves a share that names the viewer, and moves anything else to its owner's trash, such as a file of the viewer's own team.

`canWrite` also rides into every file subject the view builds, because a convert writes beside its source and a read-only view has nowhere to write ([PREVIEWS.md](PREVIEWS.md#a-file-subject-stores-identity-everything-else-is-derived)).

## What is above an item is read from its folder's breadcrumb

What the folders above an item say, such as its location or who they let in, is read from the parent's `useBreadcrumb`, the query the folder view reads, never from the item's own: every item in a folder shares it, so stepping through a folder asks for none. The server cuts both at the same folder, so they agree. The detail column, the sharing list, Share, Rename and an editor's File menu all read it. A visitor's detail column reads the item's own, since a visitor on a lone public file is refused the folder around it. The Location row names the drive as the sidebar does, or the owner or team where the server cut the chain short, then the folders down to the parent, as a link only when the viewer can read that parent.

`DriveBreadcrumb` draws the crumb row of Drive's folder list, the file view's toolbar, `DriveBrowser` and the location field. A chain from a mount root starts with the mount's name. A chain the server cut at a folder the viewer can't read (`SharedDrive.breadCrumb`) leads with Shared with me only when the viewer's Shared with me feed holds a path in it, because a public file reaches anyone signed in, a guest who signed up from the link included, and was shared with none of them. Such a chain starts at its first folder instead. The Shared with me crumb is a link only where the caller passes `onOpenSharedWithMe`, as Drive's folder list and the view toolbar do; the pickers and the location field in the other apps' dialogs have no such page and show it as text.

## One item menu serves the row and the detail column

`DriveItemMenuItems` (`drive-item-menu.tsx`) is the menu both the row's context menu and the detail column's ⋮ draw, for one item or a multi-selection, which gets only the rows with a `pluralLabel`. Each row is a `DriveActionMenuItem`, which the File menu and Trash's menu draw too. A row's `shortcut` is the hotkey constant the listing's key handler compares against, so the menu shows the key that acts; only the row's context menu names keys, because they act on the listing. The shared file actions come in through `FileActionMenuItems`, minus Save to Drive, which Drive's own Copy to… already says. Space, the detail preview and the menu row all go through the file-action registry, so none of them previews a folder ([PREVIEWS.md](PREVIEWS.md#the-host-mounts-the-runners-dialogs)).

`DriveBrowser` is a lighter layer over the same table, with no dialogs and no detail column, for the file picker and the location field. It keeps no location of its own: its host holds one `DriveLocationValue` (owner, mount, folder), the browser draws that and asks for another through `onChange`, so a folder click, a mount click and a host that moves all go one way. With a file picked, a key picks the next file it lands on but never opens a folder (`clicksOnMove`); Enter or a click does that. A mount click asks for the mount with an empty folder id, which means its root. A phone has no room for the mount column, so it picks the drive from `DriveMountSelect` above the folders, which draws the same list of drives and asks the same way. `useResolvedDriveLocation` is the one place that fills the root in, from the loaded root during render, and it stays empty while the root loads. The browser and the location field call it to draw, and a host that confirms a destination, such as `DriveLocationPicker` or the new chat dialog, calls it for what it hands on and keeps its confirm button disabled until the folder is there. `DriveLocationPicker` and `DriveFilePicker` mount their body inside `DialogContent`, so a closed picker reads no root, and the new chat dialog reads the viewer's own root.

## Menus draw their rows in one order

Every right-click and ⋮ menu composes `MenuSections` (`packages/ui/src/components/context-menu/menu-sections.tsx`). A host hands each row to a named group, and the component draws the groups in a fixed order with a separator between two that are there. So a user finds Copy, Download or Delete in the same place in every app, and a new menu cannot drift.

| Group | Rows |
|---|---|
| `open` | Open, Open in new tab, Quick preview, View comment, Reply, Forward |
| `clipboard` | Cut, Copy, Paste and Sheets' values paste, from `ClipboardMenuItems` |
| `create` | New slide, Insert, Compress, Duplicate, Edit, Rename |
| `organize` | Move to, Copy to, Archive, labels, color, assign, resolve, hide, sort, filter, Clear contents |
| `image` | A picture's Crop image, Flip horizontally, Flip vertically and Reset image |
| `arrange` | An object's `OrderMenuSub`, a sheet tab's Move left and right |
| `convert` | Convert to shapes, Convert to Sheet, Document or Slides |
| `output` | Download, Export, Print, Save to Drive, Import to… |
| `collaborate` | Add comment, Share ▸, Watch |
| `destructive` | Delete, Move to trash, Remove…, Delete row or column |

Shared rows know their group: a `FileAction` names one, and `FileActionMenuItems` draws each in its place, or one group when the host passes `group`. On a menu about something else, such as a cell, the comment rows split with `part="rows"` and `part="delete"`, so the comment's Delete sits with the cell's.

`DropdownMenuSeparator` hides itself when nothing visible stands on one side of it, so a row that renders nothing takes its separator along and no host writes separator logic. happy-dom draws no CSS, so tests read a menu as a user sees it through `menuRows` (`packages/ui/src/test/menu-rows.ts`).

Bar menus (File, Edit, Format) keep Google's order, which users know from Docs, except that their delete rows go last and red.

A context menu closes in one step, without the fade a dropdown has. Its rows are drawn from the item its host holds, and closing clears that item, so a fade would show the menu shrinking to an empty bar. `ContextMenuAnchor` hides the closed menu, which Radix then removes at once. `animate-none` would lose there, since `animate-out` comes later in the built stylesheet.

## A menu opens at once

Dropdown menus, their submenus, context menus, selects, popovers, bar menus and the app switcher have no opening motion. shadcn's fade, zoom and slide take 150 ms, a wait added to an action that is otherwise instant, so a component copied from shadcn loses its `data-[state=open]` animation and its `slide-in-from-*` classes. Closing still fades, except for a context menu, a bar menu and a submenu, which would still fade while the next submenu already stands. Dialogs, tooltips and hover cards keep their opening motion, but [a question](#every-yes-or-no-is-one-confirmdialog) closes without a fade.

## The app bar's menus are one Radix Menubar

**The menus at the left of a document app's bar are one shadcn `Menubar`, each menu an `AppBarMenu`.** They are non-modal, as Google's are: a press outside closes the menu and also reaches what is under it, so it focuses an input or selects a cell. Where that press would change something, it only closes the menu: the canvas and a formula being composed ask `pressClosesMenu` (`menubar.tsx`) on their pointerdown, which runs before Radix closes the menu. A press on a handle of the selection closes the menu and drags the handle, as nobody hits one by accident. The icon row's dropdowns and the share kebab are `modal={false}` for the same reason.

The rows are the same `DropdownMenu*` rows every menu uses. Radix gives each kind of menu its own contexts, so `MenubarContent` wraps its rows in `MenuRows`, which hands them the Menubar's parts. One row such as `ChoiceMenuSub` then serves a bar menu and a context menu alike.

Three things keep the bar from closing under the user:

- A bar menu has no exit animation. A menu that fades while the focus moves into the next one closes the whole bar.
- Once one menu is open, Radix opens the next as the pointer reaches its trigger, before the press aimed at it. `AppBarMenu` keeps a menu open through that press.
- An editor that takes the focus back as a menu closes takes it only from the body or a menu trigger (`focusLeftToEditor`), so the next menu, a dialog a pick opened or an input the user pressed keeps it.

A bar trigger is a `role="menuitem"` inside `role="menubar"`, so a test looks for a menu's rows inside `[role="menu"]`.

The bar of every document app is a `CenteredToolbar`: menus left, the icon row at the true center, the share cluster right. The icon row folds into the menus as the bar narrows, so every icon it folds away is a menu row. Sheets reads the bar's own width through a container query, the other editors the viewport. Its panes open under the bar, in the workbook's right slot, so no pane narrows the bar or folds its format row.

## The app switcher is a NavigationMenu that opens on hover

**The grip at the top left of every app is a shadcn `NavigationMenu`, not a `DropdownMenu`, because it is a list of links that opens as the mouse rests on it.** Radix's NavigationMenu waits 200 ms before it opens, so a pointer passing on its way to the browser's tabs opens nothing, and closes 150 ms after the mouse leaves the grip and the panel. It leaves the focus where it was while the mouse opens it, so an editor keeps the keys; a DropdownMenu would take the focus as it opens. A click, a tap or Enter opens it too.

- Radix toggles on every click, so the press aimed at a grip the resting mouse just opened would close it. `NavigationMenuTrigger` keeps an open menu open on a mouse click; a tap or a key still toggles.
- The panel is not portaled: it sits `absolute` under its trigger, so it needs `w-max` to size to its content instead of to the grip's width. It sits at `z-[51]`, one above the portals: a bar menu left open stays open while the mouse rests on the grip, since a hover is no press outside it, and at the same `z-50` that menu, later in the DOM, would cover the panel.
- Its panel has no `role="menu"`, so `OPEN_MENU` names its `data-slot` too: a press on the canvas only closes it, and Vector's keys stand down while it is open, as for any menu.

## The bar's menus come in Google's order

**An editor's bar menus read File, Edit, View, Insert, Format, the app's own menus, Tools and Help, as Google's do, and each app shows the ones it has.** Docs has File, Edit, Insert, Format and Tools; Sheets File, Edit, View, Insert, Format and Data; Slides and Vector File, Edit and Insert; Stickies File, Edit, Insert and Filter. A user who knows Google Docs or Sheets looks for a menu in that place, so an app that adds a menu puts it in its Google place.

Accepted: Docs has no View menu, though Google's holds Show outline, which sits in Tools here. It would be the menu's only row, and a sixth menu does not fit: at 1280 px, with the caret in a link in a wide font, Tools and the style picker print over each other. Making room would fold text color, highlight, link and image away on a small laptop.

Every editor's Edit is `EditMenu` (`packages/ui/src/components/layout/toolbar/edit-menu.tsx`): Undo and Redo, the host's rows, then Find. A host that cuts and copies hands it `ClipboardMenuItems`, the rows its right-click menus draw, so Cut, Copy, Paste, Select all, Duplicate and Delete have one label, icon and order in Docs, Sheets, Slides and Vector. Sheets adds **Paste values only** under Paste. Stickies has no clipboard rows.

## A row greys while it waits, and hides when it can never act

A row that depends on the selection or the document's state is disabled, such as Copy with nothing selected or the canvas's Insert › Comment unless one object is selected. A row the app or the user's role can never use is not drawn: a viewer's Edit in Docs and Sheets has no Cut, Paste or Delete, and on a canvas only Find. Google greys both. Eigen hides the second, so a viewer's menu is not a wall of dead rows, and a grey row means something the user can change. `ClipboardMenuItems` draws a row only when its host passes the handler, so a host gates a row by leaving it out. File › Make a copy greys for a reader as well, where Drive's Duplicate does not apply.

## A shown shortcut is the binding's own constant

A menu row shows `hotkeyLabel` of the constant its key handler binds, such as `PRINT_HOTKEY`, `ADD_COMMENT_HOTKEY` or `SHEET_HOTKEYS`, so the menu cannot name a key that does something else. The shared clipboard rows show the lib constants (`CUT_HOTKEY`, `SELECT_ALL_HOTKEY`, …) that the sheet's table and the canvas's keys bind too; Cut, Copy and Paste themselves are the browser's clipboard events, which every editor handles. ⌘K is the command palette in every app ([COMMAND-PALETTE.md](COMMAND-PALETTE.md)), so Insert › Link shows no shortcut, where Google's shows ⌘K.

## A row that deletes is red and last

**A row that deletes, trashes or removes is `variant="destructive"`**, red with its icon, alone in the last group. Google draws none of these red and puts Delete mid-menu; Eigen follows iOS and Material, so the one row that loses work is the one a user finds last and sees coloured. Move to trash is red too, even though Trash restores it. Sign out is last but plain, since it loses nothing. A share dialog's role Remove is a `SelectItem` with the same variant.

A properties panel has no Delete button. An object's Delete is its menu's last row, the Delete key and Edit › Delete, so a misclick in the panel loses nothing.

`scripts/check-standards.ts` gates it: a `DropdownMenuItem` or `SelectItem` that draws `Trash2` or says Delete, Remove or to trash fails without the variant, and so does one tinted by `text-destructive`, which leaves the icon grey.

## An icon-only button is flat, a button with text has an edge

**An icon-only button is `TooltipButton` as it comes: `ghost`, in the text color, a soft background on hover and its tooltip as its name.** The ⋮ of a bar or a row and the notification bell show theirs the same way, and a menu that closes gives its button the focus back without the tooltip, which would take the next Esc. It is 32px in toolbars, dialog footers and panel rows, and 28px in dense rows and properties panels. A select in a bar is as high as the buttons beside it, through its `size="sm"`, as a height class loses to the select's own. A row of bordered boxes competes with the one action that has a label, and the icon already says what it does.

Watch stands just left of Share in every bar that has both, a document's and Drive's details, so the two are found in one place. In a document someone may only read, the eye takes the place of Share.

A button with text keeps an edge, `outline`, or is filled when it is the main action, so Cancel, Save and Share with team still read as buttons beside flat icons.

On a page or a card, its action buttons sit at the bottom right (`flex justify-end`), like a dialog footer's, as on Space's Two-factor, Download home and Mail signature.

An icon that deletes is flat too, and not red. The red is on the Delete of the confirmation it opens (a `ConfirmDialog` with `destructive`), and on a delete button that has words, which is `variant="destructive"`. A real primary action stays filled, such as chat's Send, and the list and grid switch keeps its edge because it is one control with two options.

`TooltipButton` and `KebabTrigger` take no `outline`, so a bordered icon fails typecheck. A plain `Button` with an icon size can still take one, which review catches.

## Pink is Eigen's accent color

Pink `#f6339a` (`packages/lib/src/constants/colors.ts`) comes first in `EIGEN_ACCENT_COLORS_SHUFFLED`, the order calendars, labels, chart series and presence hand the accents out in, so what Eigen picks for a user starts in its own color. Rose and fuchsia sit close to it, so they come late ([CHARTS.md](CHARTS.md) has the reasoning).

A fixed color mapped onto the palette (`eigenColor(name, step)`) takes the nearest palette color by OKLab distance, and in doubt the lighter, less saturated step, because the originals are muted.

**The theme token `--accent` (`bg-accent`) is not this pink.** It is shadcn's name for the grey hover fill of ghost and outline buttons and menu rows, so a pink element takes its color from `colors.ts`. Each app has its own color too, `--app-current-color` (`packages/ui/src/styles/globals.css`), which tints its selected list rows, the topbar's brackets and the sidebar's New button. The meaning of every theme token is a comment beside it in that file.

## A document stays white in dark mode

Dark mode themes the app around a document, never the document. The page in Docs, the grid in Sheets, the slide in Slides and the canvas in Vector stay white in either theme, while the bars, panels and menus around them follow it. This is intended (the owner, 14 Nov 2026). `.eigen-paper` pins the light palette on such a surface ([CANVAS.md](CANVAS.md)).

## An item is one square block, and an opened item reads block, meta, sections

Cards in Stickies, comments in the document apps and events in Calendar are drawn alike, so the apps read as one. Every item drawn as a block of its own reads one class, `.eigen-block` (`packages/ui/src/styles/globals.css`): square like a list row, with one flat shadow set through Tailwind's shadow variable, so a ring on the block adds to it, and on a colored block `colorSurface`'s 2px stripe in its place. `CardTile` (a board card, a comment card in a list or the hover card, the drag overlay), the cards of a board's preview ([PREVIEWS.md](PREVIEWS.md#a-board-previews-what-its-own-document-holds)), the calendar's blocks, bars, drafts and lane ghosts, and `DetailItemBlock` read it, and none keeps a corner or shadow of its own. It comes after the search ring in the stylesheet, since the ring rounds what it rings. A floating surface around a tile, such as the hover card's popover, keeps its own `shadow-md`, as every floating surface lifts, and the tile inside it is flat: the popover's `overflow-y-auto` clips the tile's shadow. `CardTile` is a plain `div` on the class, not shadcn's `Card`, whose rounding and shadow it only overrode.

The color is `colorSurface(color)` (`packages/ui/src/lib/color-surface.ts`), whose class string and style come from `COLOR_SURFACE_CLASS` and `colorSurfaceStyle` in lib, which the API's board preview draws its cards with too, so a card has the same color in both. It is one rule for every soft surface (the owner, 19 Dec 2026, replacing the 15 Dec tile and panel tones): the fill is the color's soft tone mixed over `--background` in Oklab, as plain CSS (`softFill`), so dark mode follows with no `dark:` fill, and the text is `text-card-foreground`. Two functions in `packages/lib/src/constants/colors.ts` hold the rule. `softMark` is the color a surface marks itself with, its stripe, dot or comment corner: the color picked, so a 300, 400 and 500 calendar stay apart, but a pale palette step (50 to 200) marks in its family's 500, so a stickies card's stored 100 step marks as a 500 calendar of its family. `softTone` is what the fill mixes, and `softFill` writes it as CSS: the mark at 10%, except any yellow from 50 to 500, whose 500 mixes to cream, which fills as yellow-300 at 13% (the lemon). The owner ruled both on 19 Dec 2026, and lowered 14% to 10% on 20 Dec 2026, as a board full of cards read too heavy; the app colors' `-soft` washes in `globals.css` take the same 10%. The fill behind commented text in Docs is `softHighlight`, the same tone at 2.5 times the strength, as a few words are too small a surface to see the soft fill on. The 2px stripe at the left edge is the mark: in light mode halfway between it and the fill, as the full color was too strong there (the owner, 14 Dec 2026), in dark mode the mark itself. Where only a hex will do, such as a sheet's drop-down pill or ready highlight style, `softHex` mixes the same tone over white. The color picker has a soft row and a dull row: the soft row is that hex, and the dull row is `dullColor`, a family's 600 at 30% over white but yellow's 300, which a sheet's ready color scales end in. The shape is a class and the color a function: a shape is the same for every block, colored or not, while the color is computed per item and its classes must merge through `cn` with state classes such as an event's pending outline.

An opened item's body is built from the parts in `packages/ui/src/components/layout/app/detail-item.tsx`, in this order: `DetailItemBlock`, the item's block with its title inside, on its color's soft surface or `bg-muted` without one; `DetailMeta`, one muted line, such as who created it; then `DetailSection`s, each an `eigen-section-label` caption over its rows, 24px under what comes before it and with no gap when it is first in its parent, so a contact's first section lines up with the photo beside it. An opened card or comment takes all three. An opened event, in its detail column or an `.ics` quick look, skips the block and shows its title as a plain heading, as its color only names its calendar ([CALENDAR.md](CALENDAR.md#an-event-on-the-grid-is-drawn-as-a-card-is-and-opened-it-has-no-block)).

## A choice is a submenu with a check

**A row that shows a current option or an on state draws a check at its right edge, and nothing else does.** So every label and icon of a menu starts on one line, with no empty place in front of a choice's rows, and a menu reads as a select or a list of people does, whose check is at the right too, in the color of the text (Google's menus have it at the left). The place at the right is always kept free, so nothing jumps, and a shortcut or a count stands beside the check. A toggle in a menu of actions gets an icon, as its neighbours have. A screen reader hears each row as checked or not.

- A choice goes through `ChoiceMenuItems` in `dropdown-menu.tsx`: one row per option, the current one checked, each a `menuitemradio`. In a menu of actions it is `ChoiceMenuSub`, a submenu named for the property (Theme ▸, Assign to ▸). A menu whose trigger already names the choice lists the options directly.
- An on/off setting is one `DropdownMenuCheckboxItem`. A label only some of the selection has is `checked="indeterminate"`.
- An action that flips its item's state keeps Google's label swap instead: Watch or Stop watching, Create or Remove filter.

`DropdownMenuRadioGroup` is not exported, so a choice cannot draw Radix's dot. `scripts/check-standards.ts` fails a `DropdownMenuItem` that draws a `Check` when a condition holds. The color picker's swatches and the searchable `MemberCommandList`, a combobox, keep their own marks.

## The document apps reach Drive through one config

Only `apps/drive` mounts `DriveLayout` directly. Docs, Stickies, Slides and Sheets go through `EigenDocListView` and `EigenDocSharedView`, configured by `buildConfig` in `eigendoc-config.ts` from the EigenDocType registry, so an app gets its sidebar, list and shared views without Drive code of its own. Each list route is its `createFileRoute` line, `validateDriveSearch` and `<EigenDocListView config={…} route={Route} />`: the view reads the params, the selection and the viewer from the route it is handed, typed by shape (`EigenDocListRoute`) since every app has its own route tree, and that type fails to compile for a route whose search skips `validateDriveSearch`.

## A failed load has one look in every app

A page, list or panel that fails to load shows `LoadErrorState`: `ErrorState`'s default sentence in red, and under it, muted, what failed and why, such as "Could not load emails. Server error (500)". The caller passes `what` and the `error`, never a sentence. A page that waits for its first data returns `LoadStatus`, which is the loader or that error, and a page of a list and its details `ListPageStatus`, which also keeps a phone's way back to the sidebar. So a query's error carries only the reason: `authFailure` gets no fallback in a query, or the line would say twice that it failed. A retry button is `onRetry`, for a document, a chat's room, an open email, an app that can't start, a dialog or Space's mail download. A list page has none.

- It shows only when there is no data. A failed refetch keeps the rows on screen.
- A list beside a detail says it once: a detail that reads its item from the list closes when the list failed, so it never says "not found" about something nobody could look up.
- When a page reads several sources and some fail, it shows what it has under a warning line that names the others, as Drive's Trash and Calendar's views do.
- `ErrorState` is a `role="alert"`, so a screen reader says a failed load as it shows. The one-line forms are not, so a sidebar beside it doesn't say the same failure again.
- A small spot, such as a sidebar section or a line in a form, keeps one short line, "Could not load labels." `LoadErrorLine` draws it on a page or in a section. The backup panel writes its own, as small as the job lines it stands with.
- The bell's list and the Version history submenu show the whole look too, in a box of one width, so the sentence wraps.
- A screen that is no failed load, such as an invite link that expired or the error boundary, keeps `ErrorState` or `EmptyState` with its own words.

`check-standards.ts` fails the older wordings, such as "Failed to load".

## Every Drive list has one empty text

`DriveList` draws it, so no page passes copy of its own. An empty list shows `EmptyState`'s default sentence in place of the table or grid, so it centers in the whole list area, with a hint only where you can drop or create (the button's own label when the list creates one kind). Drawn below the table, the two `flex-1` children split the column and the sentence sat in its lower half. A page that needs other words is a different screen, such as `RequestAccessView` for a folder you can't read, or a chat's attachments column ([§ An empty side panel is one line of text](#an-empty-side-panel-is-one-line-of-text)).

## An empty side panel is one line of text

A panel beside a document, a board or a chat with nothing to list shows `EmptyState` with "No" and what it lists, in the middle and without an icon: "No comments", "No activity", "No headings", "No attachments". A button that helps goes under it as `action`, such as **Add rule** in Sheets, or the line that says how many comments the filter hides. An icon there said nothing the panel's title doesn't.

## A loader waits 300 ms before it shows

Most waits in Eigen end within 100 ms. A loader for one of those is a flash, and where it takes room the page around it jumps twice. So a loader that stands for a wait takes the class `eigen-late` (`globals.css`), a 300 ms animation that keeps it hidden and out of the layout, in Chrome, Safari and Firefox alike, also under reduced motion. A screen reader finds it once it shows. `LoadingState`, `LoadingScreen`, a pending `Button`, `SidebarSection`, `StorageUsage`, `UserItem`, `ImagePlaceholder`, `ContactAutosuggest` and the older-messages row of `ChatMessageList` have it built in.

- The class is not in `EigenLoader` itself, because some places show that as a steady part of the page, such as the setup wizard's logo, the progress dialog and the sheet's computing chip. There a late arrival would be the jump.
- What a late loader takes the place of has the class `eigen-until-late`, which hides it in the frame the loader shows. A pending `TooltipButton` gives it to its icon, so the button is never empty and its row keeps its height.
- The message of a `LoadingState` doesn't wait. It explains a wait that is already long or that went wrong, such as a document whose storage is slow, and the loader stands by then.
- Mail's "Attaching..." doesn't wait either. It says why Send is off.
- Each loader counts its own 300 ms. So in a chain of waits, a loader that already showed goes away for 300 ms when the next wait starts.

## A file's icon comes from its name as well as its MIME type

`getFilePresentation` (`packages/lib/src/core/file-presentation.ts`) takes the file name, because a `.vcf`, `.eml` or `.ics` is often stored as `application/octet-stream` and still carries its app's icon and color. It is DOM-free so lib callers such as the palette can use it. `APP_FORMATS` there is the one list the icon, the tile tint and the format badge read.

## Lists compose hooks, not a shared list component

Each list owns its rendering and composes the hooks in `packages/ui/src/hooks/`: `useListSelection`, `useKeyboardListNavigation`, `useListDrag`, `useListDropTarget` and `useContextMenu`. `email-list.tsx`, `PersonList` and `use-drive-item-controller.ts` are the working examples.

A long list draws only the rows near the view through `useListVirtualizer`: it holds the scroller's virtualizer, the spacer and each row wrapper's `data-index`, measure ref and offset, and the list passes its `scrollToIndex` to `useKeyboardListNavigation`, which every list must. The list gives each row a height estimate and the key its measured height is kept under: a row whose height depends on its place, such as `PersonList`'s first row of a letter, which carries the letter's header, puts that in its key, so a new sort or search measures it again. The menu key finds its row by that `data-index`, and in a grid the tile by its column. A new `resetKey`, such as another mailbox or search, scrolls the list back to the top once the new rows are drawn. Drive's table, Mail's list and `PersonList` use it; Drive's grid keeps its own virtualizer, since its virtual rows are rows of tiles.

**A list's Esc clears a selection of two or more rows and does nothing else.** The cursor goes with it, so the keys go on from the open row. With one row selected, which is the open one, `useKeyboardListNavigation` leaves the key alone and calls no `preventDefault`, so the detail column beside the list closes on it. In Drive the open row is the one selected row too, so Esc closes its detail. In Drive the closed row stays selected, and in Mail it keeps only the cursor, so in both the arrows go on from it. Contacts and Admin's users table drop the selection and the cursor with the detail (`openId` of `useListSelection`), so there Down starts at the first row.

Accepted: with nothing open, Down after such an Esc starts at the first row, not at the last one touched, because a cursor that stayed would let Delete take a row the user just let go of.

**The keys act on the row touched last, which has the stripe.** The open row keeps a stripe of its own, so two rows can show one. That row is the cursor: a click, a Cmd-click that selects, a Shift-click, a right-click, ⋮, a key or a drag of an unselected row moves it, and it lives in `useListSelection` beside the selection, so the two can't drift apart. A row Cmd-clicked off drops it, and the anchor of a Shift range with it. It is an id, so it stays on its row through a refetch or a new sort. `currentRowIndex` picks the one row that Enter, Space, the menu key and the arrows start from: the cursor's, else the topmost selected one, such as after ⌘A in a fresh list or a Cmd-click off, else the open one, such as after Esc or after the right-clicked row went to the Trash. A Shift range without an anchor starts from that topmost selected row too. Delete acts on the selected rows, else on that same row, which is then the open one. Mail's Delete takes the open message first, unless other messages are selected.

**A row that opens becomes the selection, whoever opens it**, such as a link or the browser's back button, so Delete never takes a row selected before it. Drive's controller and `openId` select it. An account in Admin that can't join a team can't be selected, so it only takes the cursor when it opens, and a Shift- or Cmd-click on it does nothing.

**Mail differs: a message a link or the back button opens empties the selection it isn't part of, but isn't selected itself.** That happens once, as it opens, also when the list hasn't loaded it, so a next page or a cleared search that brings its row leaves the selection alone. It takes the cursor and keeps it once it closes, also when the list lacks it, so J then starts at the first row and Delete takes no row let go of before. A new draft opens no message when its first save gives it an id: the selection and the cursor stay, so J goes on from its place once the draft closes. A message that closes as the only selected row is let go, since a selection wins over the cursor and Delete would take it wherever J went. The cursor stays, and so does a selection the user built.

**Mail's J and K move the cursor without selecting**, so there a row can have the stripe alone. X keeps the cursor on its row, so a second X lets the message go and J goes on from there. A key that archives, deletes or reports the selection leaves the cursor on its row too, or on a neighbor when that row was selected. Mail's shortcuts read `currentRowIndex` too.

Accepted: in Mail, Delete takes the row that has only the stripe, with nothing open or selected, such as the message just closed or the one J went to, because J is how someone on the keyboard picks a message, and Undo brings it back.

A row's state is a class in `globals.css`, painted in the current app's color:

| Class | State | Paint |
|---|---|---|
| `eigen-list-item` | every row, at rest and under the pointer | on hover the sidebar's grey (`--muted`), with no stripe and no app color, so it never reads as the open row; no transition, since a fade makes a moving pointer feel slow |
| `eigen-list-item-active` | the open row | stripe and wash |
| `eigen-list-item-cursor` | the row the keys act on, when it isn't the open one | stripe, and the wash only when it is selected too |
| `eigen-list-item-selected` | multi-selected | wash |
| `eigen-tile-active`, `eigen-tile-selected` | the open or a multi-selected grid tile | a full border, because the wash would cover only a tile's label strip |
| `eigen-tile` | every grid tile | on hover a fainter app-color border |
| `eigen-tile-cursor` | the grid tile the keys act on | the row cursor's stripe on the tile's left edge, drawn over the thumbnail |

A row or tile takes every class that holds, so a selected tile under the cursor shows the border and the stripe, and an open or selected one keeps its look under the pointer. A right-click or ⋮ selects its row without opening it, so that row gets the stripe and the wash, and the open row keeps its look.

The weekdays in Calendar's Custom recurrence, one joined `ToggleGroup`, show a picked day the same way, with the tile's full border and the row's wash (the owner, 23 Dec 2026). A solid fill would compete with the dialog's Done.

One context menu serves the whole list, so a list never draws a `DropdownMenu` per row. A row's button opens it from the button's own rect, because a click made with Enter reports 0,0. `ContextMenuAnchor` portals its trigger to `document.body`, because a transformed ancestor, such as a dialog's centering translate, would otherwise move the menu.

The menu key (Shift+F10 or ContextMenu) opens the same menu from the row's rect, through the list's `onMenu`; a virtualized list finds the row by its `data-index` and opens a frame after scrolling it in. On Windows and Linux the browser follows the key with a native `contextmenu` event that a keydown `preventDefault` can't stop, on Windows only once the key comes up, which would open the browser's menu, or the menu of the page behind the list such as Drive's New, over ours. `isKeyboardContextMenu` (`use-context-menu.ts`) tells a key's event from a pointer's, and the list's native listener opens the cursor row's menu for it before React's handlers on the rows and around the list run; a pointer's `contextmenu` passes on to them, and a screen reader's, with no key before it, opens the row's menu too. The listener is bound again on every render, so it reads that render's cursor and finds a list that mounts late, such as Mail's after its loading state. Inside an open menu the event lands on the focused row, and `DropdownMenuContent` cancels it, so the browser's menu never opens over a dropdown or a context menu.

**A list takes the focus back when it falls to `<body>`.** The list owns the keyboard, so `useKeyboardListNavigation` focuses it on mount and whenever the focus falls to `<body>`: a click on something that can't take focus, such as the detail column or a toolbar, leaves nothing focused, and so does a page restored from the back/forward cache, and every key would then do nothing until the user clicked a row. While a pointer is down the list waits and takes the focus on release: a press on the detail's text drops the focus to `<body>`, and Chrome ends a drag that selects text when the focus moves during it. A field the user types in keeps the focus, and so does an open dialog, such as a Rename whose field gets the focus back a moment after its question closes. A list beside something the user types in turns it off with `reclaimFocus`, such as Mail's while its inline composer is open and a chat's files, or a click in the messages would send the next keys to the files. Turning it back on, as when Mail's inline composer closes, starts over: the composer's `focusout` fires as it unmounts, before the list listens again. A key that moves the cursor also takes the focus back from a row's own button, such as its ⋮ after its menu closed.

A menu row's icon gap lives in the item primitives (`gap-4`); never add `mr-*` or a `gap-*` override to a menu icon.

## Reordering uses dnd-kit, moving between lists uses native drag, placing uses a pointer drag

Reordering in place (a stickies column, the slides rail) uses `@dnd-kit`. Dragging between lists, onto a sidebar target, or to and from the OS uses native HTML5 drag (`useListDrag`, `useListDropTarget`, `useFileDropTarget`), because dnd-kit never sees an OS file drop and only the native path carries the drag type across lists.

Placing and resizing a handle or block that follows one pointer uses `usePointerDrag` from `packages/ui/src/hooks/`: it takes the main button and follows the pointer under pointer capture. Escape, a cancelled pointer or an unmount cancels, and a window that loses the focus lands the drag where it is, because the browser may drop the release. A press that has not moved yet is dropped then, since only a release makes a click. dnd-kit has no resize. Alt or Shift, pressed or let go while the pointer rests, calls `move` again at the same place, because both reshape a resize. The grips of `ObjectTransform` run on it too. dnd-kit's sensors, `useDragScroll` and `usePointerDrag`'s default read one `DRAG_THRESHOLD_PX` from `@workspace/lib/constants/drag`, the 5 px a press travels before it becomes a drag, and so does the canvas's own move. So a shaky click on a picture, a shape or a text box selects it and writes nothing, in Docs, Sheets, Slides and Vector alike. The travel counts from the press, never less the 5 px, so a drag can go out and come back to land a pixel away. A handle, such as a grip, a crop's edge or a line's point, passes 0; only a line's midpoint dot and an elbow's pin wait 2 px, so a click on one never adds a bend.

The hook prevents the press it takes and lets it go on up the page, because an open menu closes only on a press that reaches the document. So a prevented press means it is taken: a surface around a handle, such as the canvas, a figure's box in Docs or the sheet's cells, leaves it alone. A new surface that forgets this starts a second gesture on the same press.

## Hover-revealed affordances rest visible on touch

An action shown on row hover sits in a `group` row and takes `HOVER_REVEAL_CLASS` from `@workspace/ui/lib/utils`. With a mouse it shows only while the pointer is over the row, with `pointer-events-none` until then so a click passes through. It stays in the accessibility tree, and `group-has-focus-visible:` shows it when Tab reaches its row. Never hide it with `invisible` or `hidden`, which take it from the keyboard and screen readers, and never reveal it on `focus-within:`, which keeps it shown after a mouse click. In a list with keyboard navigation a row's buttons take `tabIndex={-1}`, because the menu key reaches the same actions.

A touch device has no hover, so a hover reveal adds the matching `pointer-coarse:` variant, which the constant carries. `pointer-fine:group-hover:` opts out for a hover that is desktop-only, such as chat's message actions, which a long press opens as a menu. `scripts/check-standards.ts` gates the touch variant.

```tsx
<div className={cn(HOVER_REVEAL_CLASS, 'ml-auto')}>
    <TooltipButton icon={Edit} tooltipText="Edit" onClick={…} />
</div>
```

## Document keymaps stand down while a dialog is open

Global shortcuts use `@tanstack/react-hotkeys` (`useHotkey`), with `hotkeyLabel` (`@workspace/lib/hotkey-label`) for labels, because the library's own formatter puts a space between a Mac's symbols. Manual listeners stay for list navigation and for editors that own their keys. The library lets a Mod key through in a text field, so Mod+K opens the palette there too. A letter the keyboard types in another script, such as Russian, goes by its place on the keyboard, and a list's Mod+A reads its key through the library's `matchesKeyboardEvent` for that reason. A symbol is written as it is typed, `'?'` or `'*'`, with no Shift. A symbol under Mod+Shift goes by its place on the keyboard, `'Mod+Shift+[BracketRight]'`. A sequence is an array, such as Mail's `['G', 'I']`, and its second key runs no other hotkey. A letter after a symbol typed with Shift, such as Mail's `['*', 'A']`, also needs its Shift form, `['*', 'Shift+A']`, as an alternate, because Shift is often still down and a letter matches it strictly.

**A document-level keymap folds `useDialogOpen()` into its `enabled`.** The library leaves a focused control only the keys it uses itself, such as Enter and Space on a button, so any other key on a dialog button would act on the document behind it: Delete on a confirm button deleting the canvas selection. The hook watches the DOM for an open `role="dialog"` or `alertdialog`, so it keeps no registry. A bar menu leaves the page live, so the canvas also folds in `useMenuOpen()`, or ArrowRight in File would nudge the selected shape. A detail column has no focus trap, so the canvas folds in `useFocusInDetail()` too, in its keymap, its clipboard keys, its own Esc and its drawing tools' keys: Delete on a comment thread's Resolve or ⌘Z in its reply box would otherwise act on the drawing, and an Esc there would deselect before the column heard it. Docs' page-wide undo folds in all three, and passes `ignoreInputs`, as a Mod key otherwise runs in a text field too.

Two keymaps may register one key, such as the canvas's nudges and the file preview's paging, and their gates keep them apart. The hotkeys library warns on every second registration of a key on one target, such as the document, a disabled one included, so `EigenApp` passes `conflictBehavior: 'allow'`. A new keymap that shares a key needs a gate of its own: nothing warns about the overlap.

**A select or a bar menu that a mouse, a finger or a pen opened gives the focus back to what had it, or to the page if nothing did, and one the keyboard opened gives it to its trigger.** The library leaves a focused select or bar trigger every letter, so a trigger that kept the focus after a mouse pick would silence the page's single keys, such as Calendar's `t` and the canvas's `v`. A select inside a `<form>` is the exception and always gives the focus to its trigger, because a form hears Cmd+Enter only while the focus is inside it ([FORMS.md](FORMS.md#enter-submits-and-cmd-or-ctrlenter-submits-from-any-field)). `Select` and `Menubar` each hold what had the focus in `FocusOriginContext`, and a bar menu's `onCloseAutoFocus` that calls `preventDefault` still decides for itself. A select's row can open a dialog too, such as the calendar's **Custom…**: the list takes the whole Enter that picked, which would otherwise submit the new dialog, and that dialog gives the focus back to the select.

A suggestion input inside a dialog is a `role="combobox"` with `aria-expanded`, because Radix dismisses a dialog on Escape from a capture listener that runs before React. `DialogContent` leaves Escape alone while such a combobox says its list is open.

## One z-index scale, and app code sets none

| Layer | z-index | Examples |
|---|---|---|
| Document content | auto | everything that flows |
| Docs figure layers | -1 to 2 | a figure behind or in front of the text, and its grips, in the page's stacking context |
| In-content floating UI | 10 | inline autocompletes, suggestion lists |
| Sheet canvas overlays | 8 to 30 | selection, freeze handles, scrollbars, under `cellArea` |
| Follow | 30 and 40 | 30 is the arrow of the person you follow in Docs, Sheets and Stickies, over what the editor floats in its content; in Slides and Vector the canvas draws it in its own layer. 40 is the bar "Following Anna" |
| Portaled UI | 50 | shadcn and Radix menus, popovers, dialogs, tooltips; `FilePreview` |
| In-place menu panel | 51 | the app switcher's `NavigationMenuContent`, which is not portaled |
| Inline full-screen overlay | 100 | slides `PresentMode` |
| Toaster | library | Sonner stacks itself |

- **App components set no z-index.** They use layout instead: a flex sibling, or `absolute` inside a parent that makes a stacking context. `position: relative` alone makes none; add `isolation: isolate` to contain children's z-indices.
- Don't raise a menu above z-50. If a portaled menu is covered, lower whatever covers it.
- **Portaled layers stack by document order**: each portals to `<body>` as it opens, so at the same z-50 the later one paints above ([PREVIEWS.md](PREVIEWS.md#the-overlay-is-a-radix-dialog-so-radix-decides-which-layer-a-key-or-a-click-is-for)).
- **Anything above 50 carries a comment** saying why. Present mode is at 100 because it renders inside the shell and must cover the shell's own portals.

## Buttons navigate here, links in content open a new tab

The rule is who started the navigation, not where it points, so a user can predict it by looking. A rule keyed on the destination would make two links that look the same behave differently.

**A navigation affordance opens in the same tab**: a notification row, a Drive row, the quick-look's Open, creating a document. `openDocument()` (`packages/lib/src/core/api.ts`) has no new-tab branch. Prefer a real `<a href>` where the markup allows, so Cmd-click and middle-click still open a new tab. A link isn't checked for access before it is shown: the destination knows the answer, and the drive route redirects a 403 with `?pid=` to the item's share URL ([ACTIVITY-ROWS.md](ACTIVITY-ROWS.md)).

**A link or chip inside content opens a new tab, whatever it points at.** A URL in a chat message, a comment, a card or an email is an aside, and following it must not abandon what the user is reading. The sanitizer (`core/html-dom.ts`), the shared `LinkedText`, mail's `ShadowContent`, sheet hyperlinks, the Tiptap links and the drive-reference chip all enforce it. In a text you are editing, a click shows the [link card](DOCS.md#a-click-on-a-link-shows-its-card-and-a-mod-click-opens-it) first, and its Open link opens the tab.

Two cases leave the same-tab side: the user asked for a new tab (Open in new tab), or the destination is outside the app (downloads, the marketing site, exported HTML, mail). Mail is deliberate: a share email is read in other clients as often as in Eigen, and opening a stranger's URL in place is where a phishing host would replace the reader's inbox.

## Radix and the DOM have defaults that break a component silently

Each looks like a bug in our own code:

- `TooltipTrigger asChild` overwrites its child's `data-state`, so style a Toggle's pressed state with `aria-pressed:*`.
- A non-modal Popover inside a Radix Dialog can't scroll, because the dialog's scroll lock eats the wheel. Pass `modal`.
- A Popover inside a Radix menu closes on focus-outside. Use `DropdownMenuSub`.
- A modal Radix menu turns off pointer events on the page, so a press on another menu's trigger only closes it. Toolbar menus are non-modal for that reason.
- Radix `onOpenChange` never fires on unmount, so state it set stays behind.
- A flex item that loses `overflow-hidden` loses its escape from its minimum size too: add `min-h-0`.
- An input focused in `pointerdown` is blurred again by the mousedown that follows. `preventDefault` the pointerdown.

## See also

- [FORMS.md](FORMS.md): how a form in a dialog, a card or a page behaves
- [MOBILE.md](MOBILE.md): the breakpoints and how the shell behaves on phones and touch
- [COMMAND-PALETTE.md](COMMAND-PALETTE.md): the ⌘K palette the shell mounts
- [COMMENTS.md](COMMENTS.md): the comments column and its comments, activity and thread levels
- [PREVIEWS.md](PREVIEWS.md): the quick-look overlay, file subjects and file actions
- [SHARED-PRIMITIVES.md](SHARED-PRIMITIVES.md): every shared component, hook and type, generated
- [TYPOGRAPHY.md](TYPOGRAPHY.md): type scale and fonts
