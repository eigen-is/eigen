# Changelog

All notable user-visible changes to Eigen are documented in this file. Format follows [Keep a Changelog](https://keepachangelog.com).

## [Unreleased]

## [0.5.2] - 2026-12-18

A team gets its own email address: its mail goes to every member, or into one shared mailbox that the team reads and answers together. Mail can answer people for you while you're away, and Drive downloads a whole folder as one zip. Admins can lock a person out without deleting anything, and read who signed in and what admins changed. Repeating events in Calendar work better, and large mailboxes, drives and documents are faster. This release fixes several security issues, so update soon, and everyone signs in once more afterwards.

### Added

- **Security log** — Eigen logs sign-ins with their IP and browser, refused mail, calendar and file app sign-ins, password and 2FA changes, and admin actions. Admins read it a day at a time under **Security log** in Admin, and the owner keeps it 30 to 365 days in **Settings**. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Team mail addresses** — under **Team mail** in a team's settings, an admin picks **Copy to every member**, for a copy in each member's own inbox, or **Team mailbox**. **Internal only** keeps mail from other servers out of the copies. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Linked documents in mail to a team** — a document you link and share with **Share & send** opens for every member. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Team mailboxes in Mail** — members read a team's mail in one shared mailbox, read marks and drafts included, and answer from the team's address. Switch mailboxes at the top of the sidebar, where a dot shows unread mail in another one. New team mail gives no notification
- **Team mailboxes in mail apps** — add one to Thunderbird, Apple Mail or a phone with the team's address and an app password of your own. A member who leaves the team is signed out of it
- **Email aliases for a team** — in Admin, give a team up to 30 more addresses under **Email aliases**. Their mail arrives like the team's other mail, and a renamed address stays an alias. A team mailbox also writes from them: pick one under **From**. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Download a whole mailbox** — in Space's **Mail** settings, download your own mailbox or a team's as a zip of `.eml` files, one folder per mail folder. Read and starred marks are not kept. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Away reply** — in Space's **Mail** settings, write a message and pick the days, and each person who writes to your own address gets it once. Newsletters and mail to a team get none. It needs the spam filter. Mail shows a line while it is on. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Mark as unread in Mail** — right-click a message or a selection, or open a message's **⋮** menu, for **Mark as unread** or **Mark as read**
- **Links in events, invitations and contacts** — an address starting with `http` or `https` in an event's description or location, an invitation's location or a contact's notes opens with a click. A long one is cut to one line, and copying it gives the whole address
- **Outside guests on a team's event** — a team with a mailbox invites them from its own address, and their answers show on the event. An event that already had guests keeps the member who invited them. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Remove 2FA in Admin** — a 2FA column in Users shows who has it on, and **Remove 2FA** turns it off for a member who lost their authenticator and codes, never an admin or the owner, and emails them. A locked-out admin or owner uses `./eigen reset-2fa`. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Sign out everywhere in Admin** — ends a person's browser sessions and app passwords, makes trusted browsers ask for the 2FA code again, and closes their open mail connections, without a new password. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Deactivate a user in Admin** — locks a person out of the browser, SSO and their mail, calendar and file apps at once, and keeps their files and mail. New mail to their address on your server is refused and its sender gets an error. **Reactivate** lets them back in as before. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Signed-in browsers in Space** — see each browser signed in to your account, its IP address, the day it signed in and the day it was last used. Sign out one or all the others. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Download a folder or a selection in Drive** — right-click a folder, or several items you selected, and choose **Download** for one zip, also in a public folder. Documents, boards and chats stay out, and a note in the zip names them
- **Compress in Drive** — right-click a file, a folder or a selection and choose **Compress** for a zip beside it, `Photos.zip` for one item and `Archive.zip` for more. It counts toward your storage, and documents, boards and chats stay out
- **Area charts** — pick **Area** as a chart's **Type** in Docs, Sheets, Slides and Vector, plain, stacked or 100%. Area charts in Excel, Word and PowerPoint files come in, and export, as area charts
- **Team members in Contacts** — right-click another member in a team's list, or click **⋮**, to send them an email or start a chat. Select several members to reach them at once

### Changed

- **Signing in again** — everyone signs in once more after this update, and enters their 2FA code again in a browser they trusted. Apps on an app password stay connected
- **App passwords** — mail, calendar, contacts and file apps sign in with an app password only, also without 2FA. An app that still uses your main password needs an app password from **Integrations** in Space
- **Admin's sidebar** — pages are grouped under People, Security and Server, and **Backups** and **Landing page** have pages of their own under Server instead of sections in **Settings**. A new page opens at its top
- **A user's and a team's page in Admin** — details read as plain text, and **Edit** changes them. **Reset password** and **Sign out everywhere** are buttons under Sign-in, and **Delete team** sits in a Danger zone at the bottom, where the toolbar had small icons
- **Backups in Admin** — the server's, a user's and a team's look and work the same, with every backup in one list. **Restore** is a button beside each one that can be restored, and for the server it shows the commands with that backup's name in them
- **Large mailboxes** — marking mail read, moving, deleting and receiving it no longer hold up the server for everyone. A mail app marking 10,000 messages read is done at once, where it took about 4 seconds
- **Links in Mail** — a link in a mail opens in a new tab, where it took the place of Mail, and a web address written as plain text in a formatted mail can be clicked too
- **Quotes in Mail** — quoted text in a mail you read or sent has a line at its left and grey italic text, as when you write a reply, where it was only indented. A quote the sender styled keeps its own look
- **Answering between the lines in Mail** — press Enter in the quoted text of a reply to answer right there, where it took three Enters and never worked in a plain-text mail. Shift+Enter adds a line to the quote
- **Replying in Mail** — the cursor is in your reply as it opens, so you can type at once
- **Messages you replied to in Mail** — the reply arrow sits at the left of the message in the list, below the unread dot, where it was beside the date
- **Plain-text mail** — it shows with the blank lines, indents and spaces its sender typed
- **Very heavy mails** — a mail with over 2 MB of formatting, or one that takes over 5 seconds to prepare, shows as plain text, with **Download original** above it. A draft that heavy is not opened, so its formatting is never lost
- **Memory for Mail** — with Mail on, the server keeps a process ready that prepares mail for reading, which takes about 120 MB
- **Mail to an unknown address** — another server sending to an address on your mail domain that nobody holds is refused at once, instead of the mail bouncing later. While Eigen restarts or updates, other servers are told to try again later. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **The From address in mail apps** — a mail app, printer or script can only put the address it signs in with in **From**, or an alias of the team mailbox it signs in to. Another address of your mail domain is refused, also when it redirects a colleague's mail. Forwarding works
- **Connected mail apps** — the mail server takes up to 100 connections to one mailbox from one internet address, where it took 10, and more than 100 in all
- **The row under the pointer** — in every list it turns grey, and at once, where it looked the same as the open row. In Drive's grid a hovered file gets a fainter border than the open one
- **Delete questions** — they read the same in every app: what is deleted, what else goes with it, and that it cannot be undone when that is so
- **Edit an event with a second click** — with an event open at the right, click it again in the calendar and **Edit event** opens
- **Update emails to guests** — **Edit event** asks **Send update emails to guests?** before it tells them, as a drag does, and **Delete event** says when guests or the organizer are told
- **Today in Calendar** — the day has a light grey background in the month, week and 3-day views, and the weekend no longer has one
- **Colors of a conditional format in Sheets** — the color grid closes once you pick one
- **Cards, comments and events** — in light mode each has a soft stripe of its color at the left, as it had in dark mode
- **People and teams without a photo** — their picture is in one of Eigen's accent colors, a person's a little lighter at the top, and a member's has the color of their cursor in a shared document. Contacts outside Eigen each have a color, where all had the same red circle
- **The column at the right** — an open event, mail or file no longer has a line at its left
- **The top of every app** — the button that makes something new has the same plus everywhere and lines up with the bar beside it, and the title in that bar is a little bigger
- **Settings in Space** — each setting is one row, its name and a hint at the left and its control at the right, and a thick line starts each group. On a phone the control sits under its name
- **Pages with a form** — a page in Space's and Admin's settings, and a contact's, has its title above the form and the width of a help article. **Personal info** has the same top as a contact: your picture, then your first and last name side by side
- **Titles** — page titles, group titles and dialog titles each have one size across the apps, where it differed per page
- **Integrations in Space** — your username and app passwords come first, once for every app, and the server addresses for calendar, contacts, mail and files follow, each on one line with more room
- **Settings in Admin** — a thick line and a clear title above each group, each setting on one row as in Space, every switch at the right and plain sentences instead of colored boxes, also in a contact's edit form. **Reset** and **Save** are always there. **Guest access** and **Onboarding** have fewer groups, and the web address and mail domain are under **Server**
- **Recovery codes** — the sign-in page calls them that too, where it said backup codes
- **Large drives** — lists such as All docs or All images, search, sorting a big folder by name and moving or trashing a big folder are several times faster on a drive with many files
- **Deleting on S3 storage** — Empty trash and Delete forever remove files a thousand at a time. Emptying 2,500 files takes 3 storage requests, not 2,500
- **Team drives in large organizations** — a change in a team drive no longer reads the whole team. Uploading 1,000 files to a team of 10,000 people no longer takes over a minute
- **Large documents** — typing in a very large document in Docs, Sheets, Slides, Stickies or Vector no longer stalls now and then, and an open tab no longer makes the server go through the whole document every 5 seconds
- **Large calendars** — the month view of all calendars, and a calendar app syncing a month, answer faster. Importing a calendar file of thousands of events no longer holds up the server for everyone else
- **Sorting in Drive and Contacts** — the numbers in a name sort by value, so "File 2" comes before "File 10", as in Google Drive
- **Search in Contacts** — typing in the search of a large address book no longer lags, and a search ignores accents, so "emile" finds "Émile"
- **First use after the update** — each account's Drive, mail and calendar build new indexes once, in about a second, up to about 10 seconds from a cold disk for a mailbox of 100,000 messages. That mailbox's data grows about 9%
- **Server log** — a line starting `[loop] lag=` names the request or document that held up the server for more than 50 ms
- **Deleting users and teams** — deleting a user or team no longer holds up the server while its files go. One with 100,000 mails took about 21 seconds
- **Stopping the server after a big upload** — stopping Eigen or restoring an account no longer waits for every queued thumbnail, which could take minutes after a bulk upload of videos
- **Changes in Drive** — rename, move, trash, restore and delete forever update the list you are looking at before the server answers. A moved or restored item shows in its new place a moment later, and a new folder as soon as the server answers
- **Opening Drive** — a link to a folder starts loading its files at once, without first waiting for your own drive
- **Trash in Drive** — the sidebar no longer shows how many items the Trash holds, so opening Drive no longer downloads the whole trash
- **Inspecting a person in Chat** — `/inspect` takes someone picked from the room, as a whisper does, and shows their name and address, where it only repeated the address you typed
- **New chat messages** — a new message loads only that message, not every page of the chat you scrolled through
- **Avatars and the command palette** — a page that shows only the avatars of members and teams, and the closed command palette, no longer download your whole address book
- **Deleting a folder for good in Drive** — a file you trashed from inside it earlier stays in the Trash, and its restore puts it at the top of the drive
- **Vertical alignment in Sheets** — a cell without its own vertical alignment sits at the bottom, as in Excel and Google Sheets, on screen, in downloads and for tick boxes. Such cells in existing spreadsheets move down
- **Presenting in Slides** — the images of the next slide load ahead, so it shows at once
- **Guests with an `xn--` address** — an address counts as one guest however its domain is written, so `zoe@xn--mnchen-3ya.de` and `zoe@münchen.de` share one account. A share made to the `xn--` form no longer reaches that guest, so share it again
- **Addresses on a contact** — a contact's page shows email addresses in small letters, and an international domain as people read it. The contact keeps what you typed
- **Bar charts** — a bar chart saved before this update in Docs, Sheets, Slides or Vector shows "This chart can't be shown" and must be made again
- **Chart legend** — a pie chart made after this update shows its legend again when switched to another type, and Legend has an Auto choice that puts it back where the type has it
- **Side panels on large screens** — the properties panel, the comments list and activity in Docs, Sheets, Slides and Vector, and the activity in Stickies, are wider on a desktop, and wider again from 2048 pixels. An open comment has the width of the list, so nothing moves

### Fixed

- **Member access to a team's calendar** — Admin offered it before the calendar was on, and then dropped your choice. Turn the calendar on, save, and set the access after that
- **Edit on a team's page in Admin** — it waits until the team's settings have loaded. A quick click could save over its quota overrides and turn its calendar back on
- **A month left open overnight** — Calendar marks the new day as today, where it kept yesterday until you did something
- **Guests with an international address** — someone with an address such as `zoe@münchen.de`, or `zoë@example.com` with an accent before the @, can sign in as a guest, where sign-in failed after the right code
- **Calendar mail from international domains** — an invitation, a cancellation or an answer from an address such as `zoe@münchen.de` reaches your calendar, where it stayed only an email
- **Back to a page you left without saving** — in Space, Admin and Contacts the text you chose to drop was still there after Back from another app, as if it had been saved
- **Odd spellings of a member's address** — sharing with `jan@acme.com.`, with a dot at the end, reaches Jan, where it made a guest beside them. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Contacts with an international address** — a contact with an address such as `jan@münchen.de` can be edited and saved
- **Long names** — Create user, first-run setup and the sign-up from an invitation stop a person's name at 100 characters, and a longer one from a sign-in provider or a contact card is cut to that. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Fields with a limit** — the waitlist's note, an app password's name, a new calendar's name in Import to Calendar, the message of an access request and most email fields stop at what the server takes, instead of failing after the button
- **Email collaborators** — a very long file name is cut to fit the subject, and a long message with many paragraphs sends, where the server refused both. It names the people the mail didn't reach, where it always said "Email sent". Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Teams with a long name** — a team whose name is over 200 characters opens, where its files and settings failed to load. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Team files shared with you by name** — show in **Shared with me** with a notice, and stay there after you leave the team. One shared before this update shows once its sharing changes. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **A link to a text file you may not open** — shows **You need access** with a way to ask the owner, where the page stayed blank
- **A crash while items move in Drive** — when the server crashes as you rename, move, trash or restore a file or folder, it is where it was after the restart, where a file on the server's own disk could be listed but not open, or a restored folder showed empty
- **Text files in Drive** — an open editor keeps your unsaved text when the connection drops or your access ends, where it made way for an error
- **Your name in Personal info** — a first name of only spaces is refused, where without a last name it left your account nameless
- **Folders deleted in a mail app** — once you open Mail, the messages of a folder you deleted in another mail app no longer show in search, where they failed to open, or count toward your storage. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Missing folders in Mail** — Sent, Drafts and the other standard folders come back when a mail app deleted them or was the first to use the mailbox. Without a Sent folder, a mail you sent stayed in Drafts
- **Refused recipients in Mail** — when the mail server turns down some of a message's recipients, or all of them for good, Mail names them, instead of counting the message as sent to everyone or saying only that sending failed. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Blank lines in Mail** — a blank line in a reply or its quote is one line high, where it was two, and the blank lines you type reach the people you write to
- **Mail read as plain text** — the plain-text version of a mail you send marks quoted lines with `>` and list items with a dash or number
- **Share & send in Mail** — the button you pressed shows a spinner while the mail goes out, where all buttons only turned grey
- **Unread mark on an open message** — the open message you mark unread shows unread in the list, and Shift+I marks it read again
- **Mails that don't open** — Mail says why, and offers **Try again** when that can help, where it always said "Email not found". Reply and Forward on such a mail say so too, where nothing happened
- **Search in Mail** — a new mail with only formatted text and an attachment turns up in search and shows its first words in the list
- **Pictures in mail** — pictures inside a mail that stayed empty because of how the mail names them show
- **Email addresses in plain-text mail** — an address such as `sean.o'brien@example.com` links whole, where a click wrote to `brien@example.com`, and a name such as `@John` is no longer a dead link
- **Sending while a file uploads** — **Send** in Mail waits until every attachment is in, where a quick send went out without the file
- **Reloading while you write an email** — Mail opens the saved draft with its text and attachments, where it opened an empty email and typing on made a second draft
- **Reopening a draft in Mail** — it opens with what was saved last, also from another tab and with a file you attached just before closing, where it could open on an older copy and your next edit saved that
- **Deleting a draft you just typed in** — it stays in Trash, with your last edit, where it came back in Drafts
- **Opening another email while one is being sent** — it stays open, where it closed as soon as the send was done
- **Dropping an email on the folder it is in** — it stays in the list, where it was gone until the list loaded again
- **Moving a repeating event in Calendar** — the occurrences you changed or deleted move along with the series, also in your guests' calendars, where they stayed on the old day. A series moved before this update keeps the old ones until you delete them
- **This and following events in Calendar** — the new series keeps the right number of occurrences and the later ones you changed or deleted, where it started counting again and lost them
- **Does not repeat in Calendar** — pick it and then **All events in series**, and the occurrence you opened stays as a single event, where the series kept repeating. It can't be picked on an occurrence you changed on its own
- **Guests of one occurrence** — someone invited to a single occurrence hears when a change to the whole series changes or cancels it, where they heard nothing. Their answer for a moved occurrence names its new time
- **An occurrence you changed before** — editing or deleting it offers **This and following events** too
- **Moving an event to someone else's calendar** — every occurrence comes along, the ones you changed or deleted included, where those changes were lost. A move that failed halfway finishes when you try again
- **Your own copy of a team's event** — when you change a team's event you are a guest of, the event in your own calendar changes too
- **Invitations in Mail** — an invitation that doesn't list you, such as one sent to a mailing list or a team's address, stays an email and no longer lands on your calendar. A cancellation that names only other guests leaves your event in place
- **Invitations from a sender Eigen can't verify** — Mail says that the event is not in your calendar, where **View in Calendar** opened on nothing
- **Dates of an event in Calendar** — clearing the start date no longer replaces the page with an error and loses what you typed. A new start date moves the end along, so an event past midnight or over several days keeps its length
- **End time of an event in Calendar** — clicking into the end time of an event over several days and out again no longer ends it on its first day
- **Calendar before 1970** — a day, week or month before 1970 shows its events, where Calendar showed none
- **Damaged documents** — a document in Docs, Sheets, Slides, Stickies or Vector with part of its saved data unreadable no longer opens without that part, which its next save deleted. It offers its versions instead, and a restore keeps the damaged state as a version
- **Edits that stopped saving** — when the server fails to handle an edit, the tab reconnects and sends it again, where that edit and every later one from the tab went unsaved. An edit the server failed to store is kept when the document closes
- **Losing edit access to an open document** — the first edit the server refuses reloads the tab, which then shows what was saved, where the tab kept showing edits that were never saved
- **Changing access to a folder** — a new role on a shared folder takes effect at once in the files and chats below it that people have open, where they kept the old role for up to five minutes
- **Repeated notifications** — a repeat of a notification you already read shows as unread in the bell at once, where it stayed read until the bell refreshed
- **Storage used** — the storage figure updates every 5 seconds during a long upload or mail sync, where it waited until that stopped
- **Server memory** — a tab that stops reading its live updates, such as a sleeping laptop's, is dropped after 30,000 waiting updates and catches up when it reconnects, where the server kept queueing them
- **Restarting or updating the server** — what someone is doing at that moment, such as moving mail or uploading a file, finishes first if it takes under 10 seconds, where it could fail with an error
- **Guest sign-in codes** — the limits on asking for a code no longer keep every email address and internet address in server memory for good
- **Guests who sign out** — a guest who signed out is deleted only after the days set in **Guest access**, where Eigen could count from their invitation and delete them the next day
- **Mail apps after a sign-out** — a password reset, a deleted app password, Admin's **Sign out everywhere** and **Deactivate**, and restoring an account from a backup disconnect connected mail apps, so none keeps reading on an old sign-in. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Trusted browsers** — a password reset, or setting 2FA up again, makes every browser you once ticked **Trust this device** in ask for the 2FA code at its next sign-in. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Paste from a menu** — in Docs, Slides and Vector it says to press ⌘V or Ctrl+V when the browser blocks it, where nothing happened. In Slides and Vector it also pastes a copied picture
- **Numbers in a side panel** — after Enter or Esc a field in Slides, Vector or a chart's panel shows the value that is stored, where a 0 typed as a width stayed 0
- **Font size in Docs** — after Esc in the toolbar's size box, or Enter with the same size, you type on in the text, where the keys went nowhere until you clicked
- **Page setup in Docs** — opened from a header or footer it offers the **Page-less** tab's text width too
- **Split text in Sheets** — typing a separator beside **Other** ticks it, where the preview ignored what you typed
- **Find in Sheets** — a find on a big sheet where most cells match no longer crashes, and matches past the first 200, the current one included, are highlighted too
- **Memory in Sheets** — the tab's memory no longer grows without end while you edit a large sheet full of text formulas
- **Google Sheets files in Sheets** — an Excel file downloaded from Google Sheets opens with its columns as wide as Google shows them, where they came in about an eighth narrower
- **Excel files with several sheets** — an imported workbook opens on its first sheet, where it opened on its second
- **Charts from Word, Excel and PowerPoint** — a pie chart keeps all its series, so switching it to another type shows them, where only the first came in. Dates in a chart that counts from 1904 no longer show four years early
- **Dates written as text in Sheets** — a formula reads a date written the way Google Sheets accepts it, such as "2026JANUARY1" or "January 1 2026", so a calendar made in Google Sheets no longer shows errors
- **New chat** — **Next** adds a person you typed, where it stayed grey until you added them yourself. Cmd+Enter or Ctrl+Enter in the first step no longer creates the chat before you named it, and a large group's suggested name is short enough to save
- **Labels in Contacts** — the pencil beside a label opens only its settings, where it also opened the label's page
- **Start chat and Send email in Contacts** — they no longer show for a contact whose email field holds no address, where they could only fail
- **Older messages in Chat** — scrolling up keeps loading older messages and keeps your place, where it stopped after one batch
- **Links in Chat** — a web address with brackets in it, such as many on Wikipedia, links whole
- **Reply counts on comments** — deleting a reply that another open tab already deleted no longer lowers the comment's reply count a second time
- **Quick preview** — the next file opens at its top, where it opened as far down as you had scrolled the one before
- **Drive links ending in /root** — the link opens the drive of the owner and mount the address names, where it always opened your own
- **Default storage in Admin** — S3 details you typed under **Server settings** › **Defaults** stay when you switch the storage type away and back
- **Default storage and the backup bucket** — a new default storage that is also the backup bucket is refused, where it was saved and every backup upload then failed
- **Landing page buttons in Admin** — a button with only a title or only an address says what is missing, where Save dropped it without a word
- **Limits in Admin** — you can empty a storage limit or the number of backups to keep and type a new one, where the old number came back or the new one jumped
- **Settings that fail to load** — Admin's settings pages and Space's **Mail** and **Preferences** say so, where Admin kept loading and Space showed the defaults as your choices
- **A wrong password or a taken username** — Space's **Change password** and **Two-factor authentication** and the sign-up from an invitation say so in red under the field, where it was only a notice at the edge of the screen
- **Restoring a backup in Admin** — the question names the person or team, not their internal id
- **Keyboard shortcuts in Space** — a click on the words turns them on too, where only the switch itself worked
- **Screen readers** — switches, menus and copy fields that had no name, such as a team drive's switch and Calendar's view choice, say what they are
- **Clicking in a text box** — a click anywhere in the email signature, the onboarding text in Admin or a card's description starts typing, where only a click on its first lines did
- **Description of a new card** — its box starts about five lines high instead of two, and still grows as you type
- **Tall text in Sheets** — text taller than its row shows its first lines on screen, as in Google Sheets, where a short row cut off its top
- **About page** — scrolling stops at the footer, where it went on into empty space below it
- **Long names in a select** — a name too long for a closed select, such as a calendar's or a team drive's, ends in …, where it was cut off in the middle of a word

### Security

- **Team mounts** — team members can no longer read a team mount's S3 secret in the team's settings, which the fix in 0.3.3 missed. Only the owner backs up or downloads a team, whose backup holds that secret
- **Teams and roles** — a member can no longer read every team's name and every member's address and role through the API. Only admins and the owner can
- **S3 secrets** — a saved S3 secret is never shown again, in **Settings** or in a team's **Edit mount**. Leave the field empty to keep it, and type it again when you change the endpoint, bucket, prefix or access key ID. A new team mount asks for its secret
- **Crafted mails** — a mail whose text, links, pictures or formatting are written to overload the server no longer holds it up for everyone, when it arrives or when someone opens it
- **Signed-in browsers** — a website on a sibling subdomain of your server, such as a login system's, can no longer act as the person signed in, such as to add an admin, empty a trash or edit an open document. Nor can it sign a visitor in to an account of its own
- **Removed editors** — an editor you keep from sharing a document can no longer open up one of its inner files and go on reading it after you remove them
- **Guest names** — a guest can no longer give themselves another name, such as a colleague's
- **Saved chat versions** — someone who can read a chat or a document's comments only because it is open to everyone, and can't write in it, can no longer download a saved version, which holds whispers and deleted messages
- **Files in a chat** — deleting a message no longer deletes a file that another message still shows, so nobody can remove your file by naming it in a message of their own
- **Rate limit** — a client can no longer raise its own limit by sending requests that the server refuses
- **Images over WebDAV** — a cache in front of your server, such as a CDN, is no longer told to keep private images opened over WebDAV for a year. If you run one, empty it once after updating

## [0.5.1] - 2026-12-09

Mail gets a spam filter when you host your own mail: it files spam in Spam, learns from **Not spam** and **Report spam**, and empties Spam after 30 days. Members can sign in with your organization's login system, such as authentik or Keycloak, through single sign-on that the owner sets up in Admin. Selecting thousands of messages, contacts or files and archiving, moving or deleting them works in one go. This release fixes several security issues, so update soon. The update downloads about 0.4 GB more for the spam filter, also when you don't host mail.

### Added

- **Spam filter for hosted mail** — when you host mail, Eigen checks mail from other servers and files spam in Spam, without a notification, and deletes it after 30 days there. The setup question **Check incoming mail for spam?** turns it off. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Not spam and Report spam in Mail** — **Not spam** moves a message back to the Inbox, and an invitation the filter held then reaches your calendar. Moving mail into or out of Spam in Mail teaches the filter. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Single sign-on** — the owner connects a login system, such as authentik or Keycloak, for one email domain in Admin, and members sign in with **Sign in with SSO**. Admins choose who may use it, and add new members without a password. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Members on another mail domain** — a member whose address isn't on the server's mail domain, as with SSO for another domain, gets every app but Mail
- **A public demo server** — `./eigen setup --demo` sets up a demo anyone can enter without an account, filled with sample files, mail and calendars. It sends no mail
- **Undo in Mail with Ctrl+Z** — Ctrl+Z, or ⌘Z on a Mac, undoes your last archive, delete, spam report or read or star change, as **z** does

### Changed

- **Disk and memory** — every install downloads about 0.4 GB more for the spam filter. A server that hosts mail with the filter on uses about 120 MB more memory
- **Names of copies** — in Drive, Docs, Sheets, Slides, Stickies and Vector, a copy is named like "Report (2)" instead of "Copy of Report"
- **Copying big files in Drive** — on a drive stored in S3, a copy within that drive is made by the bucket itself, so a large file copies much faster
- **Storage bar** — the storage bar always shows in Drive and Space. Mail, Calendar, Contacts and Chat show it only once more than 85% of your storage is used
- **Banned accounts** — a ban made in Eigen 0.4.0 or earlier no longer keeps anyone out. To lock someone out, delete their account or reset their password
- **Scripts that call the API** — `/auth/admin/*` is gone: create members with `POST /settings/users` and set roles with `PUT /settings/user/:userId/role`. Mail's move, delete and flag routes take a list of message ids, and copying a message is gone

### Fixed

- **Admins and the owner** — an admin can't delete, rename, sign out or demote the owner, or give someone an admin role the Users page doesn't show. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Calendar invitations by mail** — a message that falsely claims a verified sender can't add, cancel or answer a meeting, and a cancellation that arrives late leaves a newer meeting alone. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Hostile mail** — mail for an address no account can have bounces before it reaches Eigen, and a message built to stall the server is read at normal speed. Thanks to [Tobias Sattler](https://github.com/seitsu)
- **Invitations in Apple Mail** — an invitation, update, cancellation or reply from Calendar shows once in Apple Mail, not twice
- **Large selections in Mail, Contacts and Drive** — acting on thousands of selected items takes effect at once, instead of changing only some or showing the login page. One message counts any that couldn't be changed and says why
- **Mail and other mail apps** — Mail keeps up with changes from another mail app or your phone without reloading its lists, and the bell rings only for mail that arrives
- **Moving mail** — a folder you opened earlier, such as Spam or Archive, shows the messages you just moved there without a reload
- **Accented subjects in Mail** — a subject that ends in a letter such as à or Š shows that letter, instead of a broken character
- **After a lost connection** — a page that lost its connection to the server shows what changed meanwhile once it reconnects, in every app
- **Importing contacts again** — a file from macOS Contacts imported again skips the cards an earlier import added. Cards imported before this update are added once more
- **Large address books in Contacts** — a book of thousands of contacts opens and scrolls fast, and exporting all of them works at any size
- **Folders in Drive** — a folder that showed a wrong size shows the right one, and moving or copying into a folder of thousands goes faster. The update recounts every folder once
- **Dragging between drives** — a folder in another drive, such as a team's, no longer lights up as a drop target. Use **Copy to…** instead
- **Files on S3** — a file you replace while a backup is being restored keeps your new version, and a save made while the server shuts down for an update is kept
- **Updates and busy accounts** — an update, or opening an account while something else reads its data, waits a moment instead of failing with "database is locked"
- **Stickies on a phone** — a swipe scrolls the board. Press and hold a card or column title to drag it, or let go in place for the card's menu
- **Password managers** — 1Password, LastPass and Bitwarden stay out of required name and title fields, such as a card's **Title**

## [0.5.0] - 2026-12-03

Sheets is rebuilt: large spreadsheets compute their formulas in the background, a sort takes several columns, and fill, paste, filters and row heights work as in Excel. Eigen knows people by their account instead of their email address, so a share, an invitation, a mention or a photo stays with the person and never passes to whoever later gets a deleted colleague's address. Charts in Docs, Sheets, Slides and Vector get their own background, border, axes and series settings. This update deletes every spreadsheet and empties every calendar, and can't be rolled back: download the spreadsheets you need as Excel files first, and read the breaking changes before you update.

### Added

- **Sorting by several columns in Sheets** — Custom sort has **Add another sort column**, which orders the rows the columns above it tie
- **New functions in Sheets** — TREND, FILTER, CHOOSECOLS, CHOOSEROWS and the normal distribution functions, such as NORM.S.DIST and NORM.INV, calculate

### Changed

- **Update to 0.5.0 (breaking)** — the first start converts every account and team, so Eigen is down longer than usual. If a database can't be converted, Eigen doesn't start and `./eigen logs` names the file
- **Spreadsheets (breaking)** — the update deletes every spreadsheet, trashed ones too. Download the ones you need first with File › Download › Microsoft Excel (.xlsx), and import them afterwards
- **Calendars (breaking)** — the update deletes every event and every share of a calendar, and keeps its name and color. A phone that syncs with Eigen starts over with empty calendars
- **Shares (breaking)** — a file or folder loses its share with an address on your own mail domain that has no account, and with an address that isn't valid
- **Old chat messages (breaking)** — a member can't edit or delete a message sent before the update, whispers to or from a member from before it are hidden, and old mentions show as plain addresses
- **Old assignments (breaking)** — a comment or card assigned to a member before the update leaves their "Assigned to me" and shows their address, until it is assigned again
- **Backups of one account (breaking)** — a backup of one account or team made before 0.5.0 can't be restored
- **Rollback (breaking)** — going back to an earlier version after this update isn't supported: deleted spreadsheets in a bucket don't come back, and a document opened since doesn't open there
- **People, not addresses** — shares, invitations, mentions, photos and names follow a person's account, not their email address. A new account with a deleted colleague's address gets none of their files or invitations
- **Deleted people** — show as their name with "(deleted)" in Activity, guest lists and calendar shares. Calendar's guest list has a button to remove them, and **Copy emails** leaves them out
- **Photos and names** — never come from an email address: mail from outside shows the plain picture, a contact's photo shows only on its own card, and a public link shows its owner's name, not their address
- **Sharing in Drive** — an address on your own mail domain without an account is refused: ask an admin to create it, or share with a team
- **Sharing a calendar** — only with someone who has an account on your server, or with a team
- **Calendar guests without an account** — when Eigen hosts your mail, an address on your domain without an account can't be invited until an admin creates it. When your mail lives elsewhere, it gets the invitation by mail only
- **Mentions in Chat and comments** — only a person picked from the `@` list is mentioned and notified, never a typed address. A mention shows as @ and their name, Backspace removes it whole, and the list opens anywhere
- **Whispers and emotes in Chat** — the person is picked from the room, and a name that matches nobody is refused, with your text kept
- **Editing a message in Chat** — happens in the message box, with the `@` and command lists. Whispers and emotes no longer offer an Edit that opened nothing
- **Order in Mail** — the list and search sort by when a message arrived, so mail with a wrong date no longer hides further down
- **Large spreadsheets in Sheets** — formulas compute in the background, so scrolling and typing don't wait for them
- **Sorting in Sheets** — a sort takes the whole selection, and rows with an empty cell in the sort column go to the bottom, as in Excel
- **Fill handle in Sheets** — continues weekday and month names, ordinals such as 1st, a lone date by a day and a lone time by an hour, as Excel does. A fill over merged cells merges each copy
- **Paste and Delete in Sheets** — over a filtered range they skip the rows the filter hides, as Excel does. A pasted text that starts with = becomes a formula
- **Row height in Sheets** — a row grows and shrinks with its font and text, wrapped or not, as in Excel. A row you sized yourself keeps its height
- **Rows and columns in Sheets** — the grid grows as you scroll or arrow past its end, so the Add rows box is gone. Hide works on several selected ranges at once
- **Merging in Sheets** — merging cells that overlap a merge shows a notice instead of doing nothing, and Unmerge splits a merge the selection only partly covers
- **Clear formatting in Sheets** — also clears the number format and the styles on part of a cell's text, as in Excel
- **Images in Sheets** — an image appears once its upload finishes, with its progress in the corner. Images pasted together, and a value typed or slid in the image and chart panel, undo as one step
- **Chart styling in Docs, Sheets, Slides and Vector** — a chart has its own Background, Border, Corners, Axes and gridlines, and Series sets fill and line width. An older chart may gain a border: set its Border color to None
- **Charts in Word, Excel and PowerPoint** — a chart's border, corners and unfilled bars go to the file and come back
- **Unread notifications** — in the bell, an unread row has a dot and bolder text, as unread mail does

### Fixed

- **Selecting text in Mail and Contacts** — dragging over an open message or contact selects its text, not only a double-click
- **Moving a repeating event in Calendar** — moving one date of a weekly series to another weekday with **This and following events** or **All events in series** moves the series to that weekday. A drag offers those choices too
- **Filters in Sheets** — **Create filter** on one cell covers the whole table around it, so **Filter by values** and sorting see every row
- **Collaborators in Sheets and Stickies** — in Sheets another person's outline covers the whole merged cell and shows whole on row 1 and column A. In Stickies their name sits above the card, not over its title
- **Undo in Sheets** — the undo and redo keys work right after you set the font size or apply a filter
- **Pasting a table into Sheets** — bold, italic and underline from a web page's table come along, and header cells paste bold
- **Excel files in Sheets** — a formula that points into a table, such as `Table1[#All]`, calculates after import. A function Eigen lacks keeps the value Excel saved until a cell it reads changes, instead of #NAME?

## [0.4.5] - 2026-11-27

A file, a folder or a document can be shared with anyone who has its address, without an account. Calendar gains Day, 3-day and Schedule views with keyboard shortcuts, and an event opens in a panel beside the grid. Comments in Docs, Sheets, Slides and Vector open in a column beside the page, and forms across the apps save, cancel and ask about unsaved changes the same way. Public links are on after the update, and Admin › Guest access turns them off.

### Added

- **Open recent** — in Docs, Sheets, Slides, Stickies and Vector, File › Open recent lists up to eight of your newest files of that kind, from Drive's Recent files
- **Link previews** — a link to the public site in Slack, LinkedIn or X shows a picture: the eigen wordmark over the apps, or on an About page that app's own screen
- **Day, 3-day and schedule views in Calendar** — the view menu (the sidebar on a phone) offers **Day**, **3 days**, **Week**, **Month** and **Schedule**, a list of the next four weeks' events. Calendar opens on the view you last picked
- **Hour grid in Calendar** — Day, 3 days and Week draw events as blocks on an hour grid, side by side where they overlap, with a line at the current time
- **Dragging in Calendar** — click an empty time for a new event there, or drag over a range with a mouse to set its start and end. Drag an event to move it, or its bottom edge to change its end
- **Month view in Calendar** — a trip shows as one bar, titles show on a phone, and a day fits as many events as it has room for. "3 more" under a full day lists them all
- **Keyboard shortcuts in Calendar** — as in Google Calendar: **t** for today, **j** and **k** or the arrows to step, **d**, **x**, **w**, **m** and **a** for the views, and **c** for a new event
- **Public links** — **Anyone with the link** under General access in Share lets anyone with the address view a file, a folder and its contents, or a document, without signing in. Newer edits show within about 30 seconds
- **Public links on your server** — on after the update. **Allow public links** under Admin › Guest access turns them off, and the same links open again when it is back on

### Changed

- **General access in Share** — one dropdown of Restricted, Anyone signed in with the link and Anyone with the link, in place of the lock and Unrestricted
- **Viewing through a link** — in Docs, Sheets, Slides, Stickies and Vector, viewers through Anyone signed in with the link see edits within about 30 seconds or on return to the tab. People added by name and editors see them live
- **Copying through a link** — a document, spreadsheet, presentation, board, drawing or chat you can only view through a link can't be copied, nor can a folder that holds one. Other files still copy
- **Log in from a shared page** — the top bar's Log in brings you back to the page you were on
- **App switcher** — on a computer, resting the mouse on the grid button at the top left opens the list of apps. A click opens it too
- **Dialogs** — a dialog you type in is wide, a short question stays narrow. A wide dialog keeps its buttons in view while you scroll, and on a phone they stay in one row
- **Forms** — forms work the same across the apps. Save waits for what you typed, a switch saves at once, a problem shows under its field, and Cmd+Enter (Ctrl+Enter on Windows) submits from any field
- **Unsaved changes** — Esc, the X or a click outside a dialog asks "Discard changes?" when something changed, and so does leaving a page with unsaved changes. Delete asks unless you can undo it
- **Slide backgrounds** — **Apply to following slides** and **Apply to all slides** copy the current slide's background in one step, in place of the Apply to list
- **A user's teams in Admin** — the team everyone joins is listed too, so nobody reads "Not in any team yet" while they are in it
- **Passwords in Admin** — Create user suggests a password, as Reset password does, and both show it in plain text with a copy button. Chrome no longer fills in your own sign-in there
- **Delete in settings dialogs** — a trash icon at the bottom left deletes a label in Contacts, a calendar in Calendar and a column in Stickies, and removes data validation in Sheets
- **Calendar's sidebar** — the small month sits at the bottom under a line, as wide as the sidebar, and stays in view while a long list of calendars scrolls
- **Share with team in Calendar** — Edit calendar has **Share with team** at the bottom, as the Share dialog does
- **Messages in Sheets** — a refusal, such as a blocked paste, shows in the corner instead of a box you have to close
- **Rows of attachments** — in Stickies, Chat, Mail and comments, a row of files too long to fit scrolls when you drag it, or with an arrow button at each end
- **Recent files** — the row is in the sidebars of Drive, Docs, Sheets, Slides, Stickies and Vector only, no longer in Mail, Chat, Calendar and Contacts
- **Cards in Stickies** — the items on a board are called cards in every button, menu, notification, activity row and help article, such as **Add card** and **Delete card**
- **New events in Calendar** — start an hour long, as in Google Calendar, from **Create event** and the **c** key too
- **Event details in Calendar** — open in a panel beside the grid instead of over it. The panel stays open when you reload or change week, a copied link opens it, and back closes it
- **Comments in Docs, Sheets, Slides and Vector** — open in a column beside the page, with **Comments** at its top back to the list. A link or a reload keeps it open, and a comment you closed stays closed
- **Comments in Docs** — the column lies over the page's margin. Clicking a comment's highlighted text opens its thread ready for a reply, and an open thread's text gets the find bar's amber mark
- **Back to a comment's place** — in Docs, Sheets, Slides and Vector, click the colored block at the top of an open comment to go back to its text, cell or object
- **Panels in Sheets** — the comments column and the image and chart panel open under the toolbar, so its formatting buttons stay in view
- **Activity in Stickies** — opens in a column at the right, and over the board on a phone
- **Searching comments in Sheets, Slides and Vector** — `doc:` in the command palette (**⌘K**) finds their comments too, and a hit opens the thread and goes to its cell, slide or shape
- **Back buttons** — the back at the top left is a "‹" in every app on a phone, and Drive's text editor goes back with **‹ Files**
- **Calendar's toolbar** — the previous and next arrows sit at the right, beside the view choice, away from the back at the top left. On a phone, **Today** is in the ⋮ menu
- **Messages in Mail** — an open message, draft or new message has a **Close** (X) in its toolbar, and Esc closes it unless you are typing. Closing keeps your search, and back doesn't reopen the message
- **Details in Contacts and Admin** — Esc closes an open contact, user, team or waitlist entry, and back doesn't reopen it. A contact's details sit under small headings, in Drive's preview of a contact file too
- **Details in Drive** — Share, the watch bell and the ⋮ menu sit at the top of a file's details, beside **Close** (X). Esc closes the details, and the arrow keys no longer fill your back history
- **Waitlist in Admin** — **Reject** has its own button instead of an X, which only closes the entry. With no entry open the list fills the page
- **Cards and events** — Calendar events are square, with a Stickies card's flat shadow and, in light mode, its lighter shade. Opened, a card, comment or event shows its title on top and its details under small headings

### Fixed

- **Monthly repeats in Calendar** — an event that repeats "Monthly on the last Friday" and starts in the fifth week of its month comes back on the last Friday of every month, not only in months with five
- **Repeats in Calendar** — an event set to repeat weekly, daily or another preset shows that choice again when you edit it, instead of Custom
- **This and following events in Calendar** — changing them no longer shows an earlier edited date twice. Deleting a changed occurrence of your own event no longer offers the choice, which closed the dialog without deleting anything
- **Calendar access words** — calendar sharing, shared calendar settings and an admin's team settings name access as Can edit, Can view or Free/busy
- **Switching views in Calendar** — keeps the day you were looking at, so Month to Week from November no longer lands on the last week of October. Old bookmarks of a Calendar view no longer open
- **Manage rules in Sheets** — opening it no longer puts the focus on a delete button, so Enter can't remove a rule by accident
- **Labels in Contacts** — deleting the label you are looking at takes you back to all contacts
- **Edit data on charts** — clicking a row number or a column letter selects it without scrolling the grid to its far edge
- **Dates as names in Calendar, Drive and Mail** — an event, calendar, file or mail subject written as a date, such as 2026-10-09, shows as you typed it
- **Message box in Chat and comments** — a new message or a return to the window no longer pulls the focus into the box, away from a search field or the slide you were editing
- **Share links in Drive** — closing the Share dialog a link opened no longer opens it again when you go back
- **Forms sent twice** — pressing Enter twice on New contact or Edit contact no longer creates the contact twice, and Change password in Space can't be sent twice
- **Drafts in Mail** — closing or reloading the tab before the last change of a draft is saved asks first
- **Sheet names in Sheets** — a blank or spaces-only name is refused and the old name stays, and Esc while renaming a tab puts the old name back
- **Leaving a text file in Drive** — leaving the text or markdown editor with unsaved edits asks first, even during a save, and edits typed during a save are no longer marked saved
- **Mentions and commands in Chat** — Escape closes the list and keeps what you typed, in comment threads too
- **Refusals that say why** — a refused import or download in Calendar, Contacts, Mail, Docs, Sheets or Slides, a refused app password, and a guest's sign-in code that is wrong or can't be sent give the reason instead of raw code
- **Guest access in Admin** — the days field can be emptied to type a new number, and a value outside 1 to 365 shows a message under the field
- **Dragging several items in Drive** — dropping them onto a folder moves them together, and when some fail one message says how many and why, as **Move to** does
- **Failed uploads** — the card of an upload that failed shows the file's name, no longer "Uploading" it
- **Menus on Windows** — the Menu key or Shift+F10 inside an open menu no longer opens the browser's own menu on top of it
- **Thumbnails on the server** — an interlaced PNG over 40 megapixels gets no thumbnail or preview and is left out of exports, instead of taking gigabytes of memory. A video whose thumbnail stalls leaves no process running
- **Deleting a user** — also deletes their profile picture from the server
- **Backups and restores** — Eigen keeps answering requests while a backup, verify or restore checks a large account, instead of pausing while it reads the documents
- **People typed but not added** — a guest or a person you typed and did not add yet is saved with the form
- **Code editor in Drive** — keeps what you typed when you switch between light and dark
- **Mail signature** — never opens empty when Space could not load it, so saving can't wipe the one you had
- **Signing in** — after you sign in you land only on Eigen's own pages

### Security

- **Server runtime** — the server runs on Bun 1.4.5, which fixes security issues in its web server, its encrypted connections, its DNS lookups and its decompression
- **Opening files in the browser** — in Drive, Mail and a connected drive, only pictures (not SVG), PDFs, sound, video and plain text open as they are. Any other file opens locked down, so nothing in it can run
- **SVG previews** — an SVG builds in the pictures it names only inside a document, and only pictures, never other files beside it
- **Who can share and move** — only the owner and editors added by name or through a team can change access, move an item or email its collaborators. Link editors keep editing. With Editors can share off, only the owner moves it
- **Copies in Drive** — a copy's history no longer holds the id of the file it was copied from, which anyone who could read the copy could see
- **Busy servers** — opening, previewing, converting or importing an item someone reaches only through a link waits behind the work of the people it is shared with, and a document they view is built once per change
- **Search engines** — app pages ask search engines not to index them, public links included

## [0.4.4] - 2026-11-17

Saving from Word and Excel into a mounted drive keeps a file's sharing and history, and the Trash in Drive gathers what you and your teams deleted. Times use a 24-hour clock, line spacing in Docs matches Word, and Sheets rounds numbers as Excel does. The public site gets About pages with short films of each app, and follows your computer's light or dark setting.

### Added

- **Location in Drive** — the details panel shows the drive and folders a file is in, and links to its folder. For a file shared with you, it starts at the owner's name
- **Recent files in the command palette** — ⌘K with nothing typed lists your five newest recent files, and typing puts a matching recent file on top
- **Stopping an upload in Drive** — an upload can be stopped from its progress card
- **About pages** — the public site has an About section, linked from the footer of every page, with short films of each app and of Admin
- **Pictures and films on the site** — help articles show films of what they describe. In a help article, blog post or About page, a click opens a picture or film in the same preview as Drive

### Changed

- **Times on a 24-hour clock** — Calendar, Mail, Drive, Chat, comments, version history, the admin pages and invitation emails write times as 09:00 and 14:30, not 9 AM and 2:30 PM
- **Error messages** — an error that says why, such as "Folders can be nested at most 256 levels deep", no longer ends in a code like (400). A failed upload into a document or a chat says why too
- **Theme on the public site** — on a browser where nobody has signed in yet, the landing page, blog and help center follow your computer's light or dark setting. A theme picked from your account menu there applies at once
- **Renaming a file in Drive** — the **Rename** dialog selects the part before the extension, so you can change the extension too. A file renamed to another extension gets the icon, preview and thumbnail of its new type
- **Quick preview** — the previous and next arrows sit at the left and right edges, and a video fills the preview as a picture does. On a video you clicked, the arrow keys and Space control it
- **Team drive storage** — giving a team drive new storage, or turning one on or off, reconnects all the team's open documents. They show "Storage unavailable" for a few seconds, and edits made before the change are kept
- **Lists across many drives** — **Shared with me**, **Recent**, **Watched**, search and the calendar list load at most four other people's or teams' drives at a time, and skip one that doesn't answer within four seconds
- **Documents over WebDAV** — a WebDAV client can save or copy a new file into the `media` folder inside a document
- **Line spacing in Docs** — line spacing matches Word for every font, on import and export. Text in Source Serif 4, JetBrains Mono or Excalifont sits on taller lines, and a Word file in one of them imported earlier looks looser until you set its spacing again
- **Number formats in Sheets** — numbers round as in Excel, so 1.005 under 0.00 shows 1.01, a time just before midnight shows the next day, and Excel's long date shows March 5, not March 05. Chart labels follow
- **Guest sign-in code** — the code mailed to a guest works for 15 minutes instead of 5
- **The demo** — the festival crew's world holds more of their work, such as a sponsor chart in the deck, comments on the site plan and a second team. The budget's costs chart sits beside its table

### Fixed

- **Trash in Drive** — the Trash and its count include what was deleted from all your drives and your team drives, so anyone in the team can restore it. **Empty trash** empties only your own drives
- **Moving several items in Drive** — when some of them fail, the **Move to** dialog keeps only those, so **Move here** again leaves the moved ones alone. **Delete permanently** in the Trash does the same
- **Copying to another drive** — the copy appears once it is complete, and a copied document is found by searching its text right away
- **Shared and Recent in Drive** — **Shared by me**, **Shared with me**, **Recent** and **Watched** show a renamed, moved, changed or deleted item right away, with its current name, folder, size and thumbnail. A shared file moved to the Trash and back sends you no notice
- **Download names in Drive** — a file downloads and attaches to mail under the name you see in Drive, also after a rename or a save from Word or Excel
- **Size and storage errors** — a file that is too large fails with "Upload too large" and a full drive or account with "Not enough storage left", the same words in Drive, Mail, Contacts and Calendar
- **Team drives on a phone** — **Move to**, **Copy to** and **Save to Drive** have a drive picker above the folders on a phone, so a file can go to a team drive
- **Saving from Word and Excel over WebDAV** — **Save as** into a mounted drive works, and a save keeps the file's sharing, history and watchers. Its old content no longer goes to the Trash, and a save the server refuses leaves the file in place
- **Locks over WebDAV** — a locked file or folder stays locked to everyone else, also to people with only a subfolder shared with them. A folder with someone else's locked file inside can't be deleted, moved or replaced
- **Folders over WebDAV** — renaming a file in Finder to change only its capitals works, and folder listings give addresses a client can follow on a standard install
- **Row and column changes in Sheets** — after you insert or delete rows or columns, a filter keeps its settings and a rule or chart on a whole column, such as `B:B`, still covers it. Deleting a filter's header row shows the rows it hid
- **Changing slides in Slides** — going to another slide drops the selection on the slide you left, so the properties panel no longer edits a box you can't see
- **New mail from the bell** — a mail you open from a notification stays read in the list after you move on, instead of showing its unread dot until a reload
- **Calendars that are gone** — a calendar its owner deleted or stopped sharing, and the calendars of a team you left or that was deleted, leave your calendar list
- **Guests in Calendar** — the organizer counts as a guest, so the replies add up, and a guest you add by typing an address takes the name from your contacts
- **Files on the server's own disk** — a download during a save gets the whole old or new file, and a crash leaves no half-written file. Copying a large file no longer stalls everyone else
- **Stopping Eigen** — when Docker stops answering, `./eigen stop`, `restart`, `restore` and `rollback` give up asking Eigen whether a backup runs after 20 s, instead of waiting for good
- **Rolling back on the main channel** — an update keeps all the Docker images of the version before, not only the server's, so `./eigen rollback` needs no download

## [0.4.3] - 2026-11-11

Drive gets a Recent files page, and every document app can make a copy of a file and delete its old versions to free space. Comments open on hover, and assigning one to a guest emails them. Sheets is much faster on large workbooks and keeps formulas right when rows, columns and tabs change, also with several people editing at once. Calendar invitations and repeating events, and drafts in Mail, are far more reliable. Four changes break old data: links, rules and some chart settings in existing spreadsheets need setting up again, and the storage limit for mail, contacts and calendar goes back to its default.

### Added

- **Recent files in Drive** — **Recent files** lists the files you lately opened or were notified about, from any drive, newest first. The sidebars of Drive, the document apps, Chat, Calendar, Mail and Contacts link to it
- **Make a copy** — in Docs, Sheets, Slides, Vector and Stickies, File › **Make a copy** puts a copy named "Copy of" the file's name beside it
- **Delete history** — in Docs, Sheets, Slides, Vector and Stickies, File › Version history › **Delete history…** deletes a document's earlier versions, and images and comments removed from it, to free space. It keeps the last three days, and only an owner of the drive sees it
- **Comments on hover** — in Docs, Sheets, Slides and Vector, rest the mouse on a comment to read its card. The pane lists comments by title
- **Assignment emails** — assigning a comment or card to a guest emails them a link to it, at most once an hour per document. Admin's server settings can turn this on for users too
- **Install line on the landing page** — **Show install section** under **Landing page** in Admin's server settings shows the one-line install command, with a copy button

### Changed

- **Storage limit for mail, contacts and calendar (breaking)** — the limit per user, and a team's override of it, goes back to its default of 100 MB. Set it again under **Storage quotas** in Admin's server settings and **Quota overrides** on the team's page
- **Links in Sheets (breaking)** — an existing spreadsheet opens without its cell links, and their text keeps its blue underline. Add them again, or import the Excel file again
- **Rules in Sheets (breaking)** — an existing spreadsheet opens without its conditional formats, dropdowns, tick boxes and other validation rules, and every cell keeps its value. Set them up again, or import the Excel file again
- **Charts in Sheets (breaking)** — an existing chart keeps its type, title, legend and data, and loses its axis titles and settings, stacking, and series and slice colors. Set them again in the chart's panel
- **Speed in Sheets** — editing a cell in a workbook of 100,000 formulas takes milliseconds, where it took over a tenth of a second. A large workbook opens, exports and searches about twice as fast after many row and column changes
- **Tabs and formulas in Sheets** — as in Excel, formulas, rules and links follow a renamed tab, and formulas show `#REF!` for a deleted one. A formula cut to another tab keeps reading its cells
- **Formulas Sheets can't calculate** — a function it doesn't have, such as `FILTER`, keeps the result the cell holds. Typed new, it shows `#NAME?`
- **Undo in Sheets** — once someone else edits, you can't undo your earlier row, column or tab changes, and a notice says why. Restoring a version keeps your selection, scroll position and tab
- **Sorting in Sheets** — a sort moves a cell's contents, formatting and link, and leaves borders and rules where they are. Hidden rows stay put
- **Comments in Sheets** — the pane lists the comments on every tab, and deleting a comment removes it from every cell it sits on
- **Large PDFs from Sheets** — a spreadsheet prints up to 250,000 cells, no longer cut off by its page count
- **Menus** — the Edit menus of Docs, Sheets, Slides and Vector have Paste and Select all, and Slides and Vector get Insert › **Comment**. Docs' link dialog and link menu match the ones in Sheets
- **Deleting comments** — the edit form of a comment or sticky has a Delete button that asks first. A link or notification for a deleted comment opens it as "This comment was deleted"
- **GIFs stand still in lists** — in Drive's grid, on Stickies covers and in the slide list of Slides, an animated GIF shows its first frame. It still plays on the slide and in previews
- **Folder depth in Drive** — folders nest at most 256 levels deep, in Drive and over WebDAV
- **Deleting a chat message** — the files attached to it are deleted for good, instead of landing in Drive's Trash
- **Invitation emails in Calendar** — an invitation names the event's time zone and says how a repeating event repeats, such as "Every week on Wednesday, until 15 December 2026"
- **Default drive size in Admin** — raising **Default mount (MB)** in Admin's server settings gives every existing user's drive the new size at once
- **Uploading a backup in Admin** — only the owner can upload an archive in the **Backup** section of a user or team
- **The public site** — the landing page, Support, the blog and the changelog share one layout, with a login icon at the top right. Blog posts can have a cover image

### Fixed

- **Formulas after a row or column change in Sheets** — `=SUM(A1:A3)` follows its shrunk range, and `=A2*2` over a deleted row shows `#REF!` instead of its old number
- **Editing together in Sheets** — links, tabs, filters, rules, frozen panes and undo no longer clash or get lost when two people edit at once
- **Smaller fixes in Sheets** — dozens of fixes to moving, filling and pasting cells, merged cells, frozen panes, typing formulas, validation, the link card and Excel downloads
- **Comments in Docs** — **Add comment** on a text box works, and resolving a comment removes its highlight
- **Version history** — restoring a deck or drawing brings back the comments deleted since, and other open tabs show the new list of versions at once
- **Pictures cropped in Google Slides** — a picture Google Slides cropped to fit its box no longer comes in squashed
- **Downloads that fail** — a document too big to download or print from Docs, Sheets, Slides or Vector says so, instead of showing a server error or timing out
- **Drafts in Mail** — a failed save or a crash no longer loses a draft, and a draft edited in another mail app keeps both versions' text. A draft saved before this update loses its Bcc and its links to Drive documents
- **Sent mail** — a tab left open after a send can no longer pull the message back into Drafts or send it twice
- **Invitations and repeating events in Calendar** — dozens of fixes, so answers, cancellations, moved dates and guest changes reach the right people and dates, across time zones and other calendar apps. Changing only an event's color or reminder no longer emails its guests
- **Calendar files from others** — a calendar file from a mail invite, a calendar app or an import can no longer freeze the server
- **A refused Save** — saving an event, a contact or your personal info that someone changed meanwhile is refused, and keeps what you typed
- **Sending in Chat and comments** — a send that fails keeps its text and files, and changing room clears what you were about to send
- **Losing access to an open document** — removing someone from a team or organization, deleting their account, resetting their password or signing out everywhere cuts off their open documents within 15 seconds
- **Copy link** — a copied share link starts with your server's address, so it opens when you paste it in a mail or chat
- **Sharing in Drive** — items of a deleted person or team leave Shared with me, and removing a share no longer notifies someone who never had the file
- **Deleting during an upload** — on local storage, deleting a file while an upload of the same name runs no longer loses the new file
- **Restoring a deleted account or team** — restoring a deleted team, or a deleted user whose address another account now holds, is refused before it changes anything, and a failed restore no longer reloads open tabs
- **Mail apps during a restore** — a mail app signing in while an account is restored is told to try again later, instead of making the restore fail

## [0.4.2] - 2026-11-03

Sheets scrolls and looks things up faster, copies and pastes validation rules and hidden rows as Excel does, and its dialogs read and behave like the rest of Eigen. Docs gets styled tables of contents, and emoji, Chinese and Korean text and equations draw the same in the apps and in downloads. Every update now makes a Full backup, `./eigen rollback` keeps today's data, and an update can warn open tabs before Eigen restarts. Three changes break old data: Vector and Slides text boxes saved by an earlier version disappear, Sheets validation rules need setting up again, and Light backups can no longer be restored. After you update, reload any tab you have open.

### Added

- **Demo reset warning** — a demo warns five minutes before its hourly reset, with a countdown at the bottom of the page
- **Table of contents options in Docs** — select or right-click a table of contents to pick Plain text, Dotted or Links, the heading levels it lists and each level's font, kept in PDFs and Word files. ⌘-click a line (Ctrl-click on Windows and Linux) to jump to its heading
- **Row menus from the keyboard** — in the lists of Drive, Mail and Contacts, Shift+F10 (fn+Shift+F10 on most Mac keyboards) or the Menu key opens the menu of the row under the cursor
- **Unread comments on cards** — in Stickies and in the comment panel of Docs, Sheets, Slides and Vector, a red dot marks each card with a new reply, mention or assignment for you
- **A warning before a restart** — `./eigen update`, `./eigen rollback` and `./eigen restore` take `--in 10m "Back at three"`, up to an hour, and every open tab counts down in a banner. Ctrl+C or a lost SSH session cancels

### Changed

- **Text boxes in Vector and Slides (breaking)** — a text box saved by an earlier version disappears when its drawing or deck opens. Text inside shapes stays
- **Open tabs after an update** — every open Eigen tab reloads by itself once the updated server is back. Anything a tab had not saved yet is lost, such as text typed while the server was down
- **Dialogs and the keyboard** — dialogs in Sheets, Docs, Drive, Calendar and Admin close, save and return focus as in the rest of Eigen, and a failed save keeps what you typed
- **Enter in a link field** — on a card or in an email, Enter adds the link without also saving the card or sending the email
- **Scrolling in Sheets** — the grid keeps up with a wheel or trackpad scroll on a 120 Hz screen, frozen rows and columns and large sheets included
- **Validation rules in Sheets (breaking)** — an existing spreadsheet opens without its dropdowns, tick boxes and other validation rules, and every cell keeps its value. Set the rules up again, or import the Excel file again
- **Copy and paste in Sheets** — as in Excel, cells copied or cut in the same tab replace the validation rules and links where you paste, and a copy, cut or move takes hidden rows and columns along. A rule on a whole column covers every row, below the data too
- **Whole-column lookups in Sheets** — a sheet with 20,000 lookups into whole columns of 64,000 rows, such as INDEX and MATCH over `B:B`, opens about three seconds faster
- **Cell references in conditional formatting** — a value that starts with `=`, such as `=B1`, follows that cell as it changes, as in Excel. Without the `=`, `B1` is text
- **Emoji** — emoji draw in one monochrome font in the color of the text, in the apps and in PDF, web page and SVG downloads
- **Chinese, Japanese and Korean** — Chinese and Korean draw in Noto Sans SC and KR in the apps and those downloads, and a PDF no longer prints Korean as boxes. Japanese kanji draw in their Chinese forms
- **Equations in Docs** — equations draw in New Computer Modern Math, so they look different, and the PDF and the web page show them in the editor's font
- **Web page downloads** — a download carries only the parts of each font its text uses: a short document is about 380 KB instead of 1.2 MB, a sheet or deck about 310 KB instead of 1 MB
- **PowerPoint files** — a picture set to Fit or Fill downloads as one picture and comes back the same, and one cropped evenly on two sides comes in as Fit or Fill. A top-aligned text box downloads set to fit its text and comes back as a text box
- **Uploading several files in Drive** — a file that fails no longer stops the files after it
- **The server image** — the server's Docker image leaves out packages nothing used, such as libvips and ImageMagick. SVG thumbnails draw Chinese and Korean text
- **Light backups (breaking)** — every `./eigen update` makes a Full backup, and `./eigen backup --light`, `./eigen update --full` and Light in **Back up now** are gone. Eigen can't restore or list the Light backups of 0.4.1 and before, and leaves their files alone: delete them with `sudo rm backups/server-*-light-*`
- **Rolling back** — `./eigen rollback` keeps today's data when the version before opens it, and puts the update's backup back only when that version can't. If another check fails, it stops and leaves Eigen running as it was
- **Restoring a user or team in Admin** — the account keeps working while its backup is unpacked and checked, and goes offline only for the swap at the end. It needs room on the data disk
- **Private backups** — only Eigen's own user can read the files inside a backup. `backups/` gets the install folder's group and mode 2750, or stays as it is with a warning when other users share that group
- **Stopping during a backup** — before it stops Eigen, `./eigen` waits for a running backup or its upload
- **Copies a restore kept aside** — `./eigen status` lists the `data.pre-restore-*` and `.env.production.pre-restore-*` copies a restore leaves, each possibly as large as `data/`, with the command to delete them

### Fixed

- **Printing** — printing a document, an email or a contact waits for its fonts, and a few seconds at most for its pictures, so they show on the page
- **Moving and editing equations in Docs** — drag an equation to move it, as you drag an image, and what you type in the **Equation** panel stays when someone else types above the equation
- **Restoring a version in Docs** — charts, images and equations keep their data, size and display when you restore a version while the document is open
- **Pictures and text boxes from Word files** — they stay on the page and line up at the size Word draws them. Older Word text boxes keep their theme-colored fills and outlines and their wrap side
- **Editing together in Sheets** — every tab ends with the same cells, the later of two edits to a cell winning, edits made offline too. A row someone inserts or deletes moves your selection
- **Formulas in Sheets** — formulas with spaces such as `=A1 + 1`, INDEX, and whole columns on another sheet or after a row insert or a paste below the data recalculate when their cells change. Sheet names in formulas ignore case, as in Excel
- **Filters and hidden rows in Sheets** — applying, changing or clearing a filter leaves the rows you hid by hand hidden
- **Custom sort in Sheets** — with **Data has a header row** ticked, the header row stays where it is
- **Copying in Drive** — a copy larger than the upload size limit works if it fits in the free space, items with the same name each keep their own name, and a retry copies only what failed. A copy that fails part way leaves no half-copied folder
- **A copy that never ends in Drive** — a folder copy takes only what the folder held when it began. Moving the target into the folder meanwhile, or two copies between drives in opposite directions, no longer copy on until the drive is full
- **Several screenshots in one message** — a message with pasted screenshots of the same name posts with all of them, in Chat and in the comments of Docs, Sheets, Slides, Stickies and Vector
- **Finder and rclone over WebDAV** — moving and copying no longer fails. A copy is held to the drive's free space and the upload size limit, and a lock lasts until it expires or the client releases it, instead of ending when your drive goes idle
- **Slow transfers in Drive and WebDAV** — a slow upload, copy, convert, export or import no longer fails when it runs past five idle minutes
- **Staying connected** — live updates and open documents stay connected while the tab is open, and reconnect after a restore
- **One data folder, one server** — a second Eigen server on another machine or VM, such as one that reaches `data/` through a Docker Desktop folder or WSL2, refuses to start while the first one runs
- **Crafted backups** — a backup someone uploaded can no longer make an interrupted restore of one account move another account aside
- **Uploads after a restore** — a whole-server restore of an older backup keeps the files it had not yet sent to an S3 bucket
- **The trash after a restore in Admin** — a file trashed before the backup stays in the trash for the full retention period, instead of being deleted for good seconds after the restore
- **The owner's backups in Admin** — only the owner can back up, restore, upload, verify, download or delete backups of the owner's account. Other admins no longer see its **Backup** section
- **S3 uploads cut short** — an upload to S3 that gets cut short can no longer overwrite newer edits

## [0.4.1] - 2026-10-28

Docs gets page-less documents, text boxes, a table of contents and an outline, and an image can sit behind or in front of the text. In Sheets you can style part of a cell's text, and undo keeps up with other people's edits. In Slides and Vector you can type in shapes, and charts can show their values. After you update, reload any Docs document you have open, or a tab still on 0.4.0 deletes the text boxes and tables of contents it receives and can shrink wide tables for everyone.

### Added

- **Page-less documents in Docs** — **File → Page setup…** or **Format** turns a document into one continuous column with no page breaks, headers or footers, as in Google Docs. It still prints on its paper
- **Text width** — pick **Narrow**, **Medium**, **Wide** or **Full** for page-less documents. Your width follows you to every device, and the people you share with keep theirs
- **Wide tables and images** — in a page-less document, a table can grow past the text and scroll sideways, and an image or chart can be as wide as the paper
- **Page-less Word files** — a Word file in Web Layout opens page-less, and a page-less document downloads in Web Layout
- **Text boxes in Docs** — **Insert › Text box** adds a box you type in where it stands. Place it in line, beside, behind or in front of the text, and drag it anywhere
- **A text box's look** — the **Text box** panel sets its size, fill, outline, corners, padding and where its text sits. The box grows with its text
- **Text boxes in Word files** — come in and go out as text boxes, in place and with their look. One inside a header, footer, footnote, group or drawing canvas comes in as text
- **Images behind or in front of text** — in Docs, drag an image or chart anywhere, behind or in front of the text. It moves with its paragraph, and Word files keep it. On a phone, use **Format → Image**
- **Image and chart size in Docs** — set the width and height in centimeters, with **Keep aspect ratio**. A stretched image stays stretched in prints, downloads and Word files
- **Table borders in Docs** — all borders, a box or none, in any color, from the **Table** panel or **Format › Table**. A new row or column copies its neighbor's borders and fill
- **Table borders in Word files** — keep their colors, widths and dashes both ways, and a borderless Word table stays borderless
- **Outline in Docs** — **Tools → Show outline** lists the headings on the left. Click one to jump there. On a desktop it stays open across documents in that browser, on a phone it's in the **⋮** menu
- **Table of contents in Docs** — **Insert → Table of contents** lists the headings down to Heading 3 and stays up to date. Click a line to jump. PDFs show page numbers, and Word downloads hold Word's own
- **Tables of contents in Word files** — come in as a live table of contents, and the import message says when its entries differed. A **Contents** title above it stays normal text, not a Heading 1
- **Bra-ket notation in equations** — `\bra`, `\ket`, `\braket`, `\expval`, `\mel` and `\ketbra` in Docs equations, with brackets that grow to fit
- **Styling part of a cell in Sheets** — while you edit a cell, make selected words bold, italic, underlined, struck through, or another color, font or size. Pasted text comes in plain, and Excel downloads keep the styles
- **Italic and underline shortcuts in Sheets** — **Ctrl+I** and **Ctrl+U** (Mac: **⌘I**, **⌘U**) work on selected cells, and with **Ctrl+B** on selected words in a cell
- **Slides on a phone** — a row of slide thumbnails sits under the slide. Tap one to jump to it
- **SmartArt in PowerPoint files** — comes in as shapes and text you can edit. One saved without its shapes, as LibreOffice does, leaves a **SmartArt not imported** box with its text
- **Chart data labels** — **Data labels** writes each value on a column, bar or line chart, in Docs, Sheets, Slides and Vector. Labels that would overlap hide, and Office files keep them both ways
- **What a download left out** — after a download, or a print from Docs, a message counts what the file left out or drew simpler, and says when part of it couldn't be read
- **Preferences in Space** — a new page for the theme (Light, Dark or System) and Celebrations
- **Celebrations** — now and then, ticking the last box of a checklist on a Stickies card or a comment card bursts confetti
- **Text in shapes** — in Vector and Slides, double-click a rectangle, diamond or ellipse, or select it and press Enter, to type in it. Text that does not fit spills past its edge

### Changed

- **Labels in sentence case** — buttons, menus, dialogs and fields in Admin, Calendar, Chat, Contacts, Docs, Drive, Mail, Sheets, Space and Stickies capitalize only the first word and names, such as **Reply all**
- **Menus in Docs, Sheets, Slides, Vector and Stickies** — with a menu open, point at another or use the arrow keys to open it. One click switches menus
- **Links** — underlined, as in Word and Google Docs, in Docs and its downloads, Stickies, the email you write in Mail, the help center and the blog
- **Tables in Docs** — a table keeps its column widths when the page gets narrower, and scrolls sideways. A table in a list or a cell still shrinks
- **Decimals** — Docs margins show two decimals, such as 2.00 cm. Number fields in Slides and Vector show at most two, and line height and letter spacing at least one, such as 1.0
- **Shortcuts in the Sheets menus** — **Edit** shows the shortcut of Undo, Redo, Cut, Copy, Paste, Find and Find and replace, and **Format → Text** shows it for Bold, Italic and Underline
- **How far undo goes in Sheets** — back 200 steps, and no further back than the tenth latest insert or delete of rows, columns or sheets
- **Large sheets in PDFs** — a sheet too large for the PDF keeps the columns one page holds, 192 at the default width. A web page download keeps more while all its rows fit
- **Shapes in PowerPoint files** — a shape with text imports and exports as one shape holding its text. Text boxes, titles, text on a line or arrow, and turned text stay text boxes
- **Forwarding email** — a forward brings the original's attachments, inline pictures too. Remove one with the **X** on its chip
- **Contacts** — the list fills the page until you open a contact. A link to a deleted contact opens to **Contact not found**
- **Teams in Admin** — teams get a list page, like users. To add people, select them on the **Users** page, right-click and choose **Add to team…**, which replaces dragging them onto a team
- **Users in Admin** — a user's details list their teams, with **Add to team** and a **×** to take them out of one
- **Restore commands in Admin** — the server backup settings show each restore command with a copy button
- **Space home** — admins get an Admin tile, and **Help and support** takes the help center's teal
- **Help center colors** — each app's section shows its title in the app's color, such as amber for Mail

### Fixed

- **Undo in Sheets while others edit** — undo finds your cell after others insert or delete rows, columns or sheets, skips a cell someone else changed since, and keeps their edits
- **Formulas after an undo** — every formula an undo or redo touches shows what its cells give now, and undoing a row delete repairs the formulas it broke
- **Others' edits in Sheets** — show up on a sheet you never opened, and while the spreadsheet is still opening. Closing a spreadsheet leaves everyone else's view and undo history alone
- **Typing in a cell while others edit** — your cell moves with its row or column as others insert or delete them, so Enter writes where you meant. If they delete it, the edit closes
- **Formulas across sheets** — a formula that points at another sheet follows the rows and columns inserted or deleted there, in downloads and previews too, and for whoever opens it next
- **Undo while you type in a cell** — **Ctrl+Z** (Mac: **⌘Z**) undoes only your typing
- **Delete in Sheets** — Delete and Backspace clear cells, links too, and keep their formatting, as in Excel and Google Sheets
- **Errors in Sheets formulas** — a formula sees an error in a cell it reads: with 1/0 in B1, `=IFERROR(B1,"none")` gives none and `=B1+1` gives #DIV/0!. COUNTIF counts the error cells you name, and AGGREGATE can skip them
- **Errors in Excel files** — error cells such as #N/A import and export as errors, and `#N/A` typed into a text-formatted cell stays text
- **IFERROR in Sheets** — gives its fallback for a mistyped name. An Excel function Sheets can't calculate yet, such as FILTER, shows #NAME?, and an imported file keeps Excel's value
- **Sheets shortcuts on other keyboard layouts** — copy and cut work on Dvorak, and bold, italic and underline work in a cell on Russian and Greek layouts. On a Mac they take **⌘**, as in Docs
- **Wrapped text in Sheets** — **Wrap** or a bigger font size makes the row tall enough for the text, and a cell that mixes styles breaks its lines between words
- **Color scales in Sheets** — short colors such as `#f00` shade cells instead of leaving them blank
- **Conditional colors in Sheets** — a cell a rule colors keeps that color while you type in it, and when you copy it into another app
- **Link cards in Sheets** — a menu or dialog open over a link cell no longer shows that cell's link card
- **Resizing a chart in Sheets** — a large sketched chart keeps up with the pointer
- **Sheets menus on a phone** — all six menus fit a 390 pixel wide screen, and a narrower one scrolls
- **Names and charts in search** — search finds a chat message or emote by a person's name, and a spreadsheet by its charts' titles and series names. Comment results in the command palette name who wrote last
- **Inserting an Excel file in Sheets** — an insert that would make the spreadsheet larger than an import allows is refused with **This spreadsheet is too large to import**, and nothing changes
- **Excel named ranges** — a formula like `=SUM(Sales)` keeps working as its cells change, though the name isn't kept. A dropdown from a named range comes in as a list, and the import message counts names Eigen can't follow
- **Excel row heights** — a normal-height row with wrapped text stays normal, and Excel downloads keep the heights Eigen shows
- **Copied charts** — a chart copied from Sheets into Docs, Slides or Vector keeps its axis number format, so 25% doesn't turn into 0.25
- **100% stacked charts in Office downloads** — the axis runs from 0% to 100%
- **Spreadsheet PDF** — thousands of small sheets print the first 2,000 instead of failing, and a cell of thousands of lines prints on one page
- **Spreadsheet downloads** — a spreadsheet with very many charts or pictures downloads with the ones that fit instead of failing, and so does its preview. A picture too large to process is left out
- **Spreadsheet previews** — a merged cell cut off at the edge shows no border there. An image or chart on a sheet with hidden columns shows within the first 50 visible columns
- **Wide tables in Docs PDFs** — a table wider than the page fits it in the PDF and web page download, with no columns cut off. A word too long for its column breaks inside its cell
- **Long tables in Docs PDFs** — a table continues on the next page instead of jumping there whole, and a tall row splits, as in Word
- **Pictures in downloads** — a document, spreadsheet or deck with photos downloads as a PDF much faster and at a fraction of the size. Office files and PDFs store photos as JPEG, and only see-through pictures as PNG
- **Pasted photos in Docs downloads** — web page and PDF downloads strip a pasted photo's camera details and location, as Word downloads do. An animated GIF shows its first frame, and an image that can't be cleaned is left out
- **Pictures in footnotes** — a picture in a Docs footnote sits on a line of its own, not beside the note's text
- **Comments in downloads** — web page downloads and Drive previews show commented text without the yellow highlight
- **Long code blocks** — many long code blocks with no language set no longer stall a download or preview. Past about 65,000 characters in all, the rest has no syntax colors
- **PowerPoint arrows** — bent and curved connectors keep their arrowheads, and come in as elbow, sharp or curved arrows
- **Saving a text file in Drive** — a save over someone else's newer change shows **File conflict** instead of overwriting it. Recent activity lists your save as an edit, not an upload
- **Paths in Drive** — a file or folder shared with you shows its path from **Shared with me**, a public one from the first folder you can open, a team drive's from the drive's name, each folder a link
- **Closing a text file shared on its own** — takes you back to **Shared with me**, not to an access request for its folder
- **Team drives** — a file someone adds, renames, moves or trashes in a team drive or shared folder shows at once in the open view of everyone who can open it. A big upload fills the list as it goes
- **Trash in Drive** — a file or folder deleted for good leaves the Trash in your other tabs too
- **Unread counts in Mail** — reading a message in another mail app clears its count at once
- **Sharing a calendar** — the list of who has access refreshes at once in every open tab when a calendar is shared or stops being shared
- **New events late in the evening** — in Calendar, a new event made after 23:15 ends on the next day instead of before it starts. So does one with **All day** turned off that late
- **Job titles in Contacts** — a contact with a job title and no company shows the title under the name
- **Finding a person in a filter** — **Home** and **End** in a person search, such as Stickies' **Filter › Assigned to**, move the cursor on Windows and Linux
- **Passwords with accents** — a password with accents or other non-English letters works for calendar, contacts and file sync
- **Last active in Admin** — a mail, calendar or file client that signs in with an account's password no longer counts, so it shows when the person last used Eigen in a browser
- **Picking a theme** — the theme changes the moment you pick it, without a **Settings saved** message
- **Deleting a team in Admin** — removes its drives, files and calendar from the server. A team being backed up or restored can't be deleted, and the dialog says why. The default team has no delete or remove buttons
- **Backups on a shared server** — `data/`, backups, `./eigen`'s log and what a backup, check or restore unpacks are readable by Eigen's own user alone. 0.4.0's backups are locked down at the next start, and `backups/` itself stays readable
- **Updates on the main channel** — an update to a new build of `main` makes a Full backup when a change not released yet is marked as needing one
- **Restore and rollback** — when one would set aside the folder of a user or team made since the backup, it lists them and asks again before it stops Eigen. A user or team being deleted can't be restored
- **Setup copies of the accounts** — `./eigen status` lists each copy of the login database that setup kept, and how to delete it

## [0.4.0] - 2026-10-26

Eigen now opens and saves Word, Excel and PowerPoint files. Docs gets equations, page setup, headers and footers, and footnotes. Docs, Sheets, Slides and Vector get charts. After you update, reload any document you have open, or a tab still on 0.3.3 deletes the equations, footnotes and charts it receives.

### Added

- **PowerPoint files** — convert one to a Slides deck in Drive, import one into the deck you have open, or download a deck as PowerPoint. Shapes, pictures and backgrounds come along
- **Word files** — keep their equations, headers and footers, footnotes and page setup
- **Excel files** — keep their hidden sheets, tab colors and pictures, both coming in and going out. A cell with mixed formatting in its text, such as one bold word, keeps it
- **Charts in these files** — come in as charts you can edit, not as pictures, with their background, text color, line color and line widths
- **Charts in downloads** — a chart in a Word, Excel or PowerPoint download stays a chart, not a picture. Sketched, hatched, dashed, gradient, rotated and see-through charts come out plain, solid and upright
- **Chart data in Word and PowerPoint downloads** — a chart keeps its numbers in a small spreadsheet inside the file, the way Word and PowerPoint keep a chart's data
- **Import into a spreadsheet or deck** — add a file's sheets or slides to the one you have open, or replace it with the file. Eigen saves a version before it replaces anything, so you can go back
- **What didn't come across** — after you import a file into an open document, spreadsheet or deck, a message counts what Eigen left out or simplified, such as a chart it can't draw
- **Pictures left out** — a Word or PowerPoint picture Eigen can't bring in leaves a **Picture not imported** mark where it was, in Docs and in Slides. A chart Eigen can't draw leaves a mark too
- **Equations** — write math in Docs in LaTeX and watch the preview as you type, or pick symbols from the menus above the field. An equation sits in line with the text or on its own line
- **Pasted math** — math copied from Word for the web, or from most web pages that show math, pastes as an equation you can edit
- **Equations in downloads** — PDF, web page and Word downloads keep your equations
- **Charts** — add a column, bar, line or pie chart in Docs, Sheets, Slides and Vector. **Edit data** opens its numbers in a small sheet
- **Chart axes and stacking** — hide an axis, reverse the order of the categories, or stack a column or bar chart, plain or to 100%
- **Charts in Sheets** — a chart follows the cells it shows, so it changes when they do. You move, resize, rotate and stack it the way you do a picture
- **Copying charts** — a chart you copy into another Eigen app stays a chart you can edit
- **Chart style** — a chart takes the same fill, stroke and sketch style as a shape. In Vector and Slides you can turn one into shapes
- **Download image** — right-click a chart, or a selection in Vector or Slides, to save it as an SVG picture. This works when you can only view, too. The text in the picture stays real text
- **Page setup** — choose the paper size, orientation and margins in Docs. The editor, printing and every download use them
- **Slide size** — switch a deck between widescreen 16:9 and standard 4:3
- **Headers and footers** — add them in Docs, with page numbers and a page count. The first page can have its own. They show on every page when you print, and in PDF and Word downloads
- **Footnotes** — add numbered notes in Docs. In a PDF they print at the bottom of their page. A document with more than 1,500 notes, or one longer than a page, lists them after the text instead
- **More formatting in Docs** — line and paragraph spacing, indents, a font size box on the toolbar, and a background color for table cells
- **Normal text in Docs** — **Update 'Normal text' to match** gives all normal text the look of the text at your cursor
- **New functions in Sheets** — XLOOKUP, XMATCH, TEXTJOIN, MAXIFS and MINIFS calculate, and so do Excel's dotted names such as STDEV.S and NORM.DIST
- **Download from the command palette** — with a document selected in Drive, ⌘K offers **Download as** in each format its File › Download menu has

### Changed

- **Find and replace** — ⇧⌘H opens it in Docs, Sheets and text files in Drive, as in Google Docs. In Docs, ⌥⌘F inserts a footnote
- **Printing from Docs** — Eigen prints through a PDF, so headers, footers and page numbers print too. Offline, with edits not yet saved, or when the PDF fails, it says so and prints from the browser without them
- **Nested numbered lists** — number by level, as in Google Docs: 1., then a., then i. Existing lists change too. To keep 1. 2. 3. on every level, pick that style for the list again
- **Text in Sheets** — long text spills into the empty cells next to it
- **Alignment in Sheets** — numbers and dates line up on the right, and TRUE, FALSE and errors in the middle. A tick box sits in the middle of its cell, or on the left when it has a label
- **Column widths in Sheets** — an imported Excel file's columns are as wide as they are in Excel
- **Font size in Sheets** — the size box takes any size from 1 to 400 points, half points too, where it stopped at 6 and 96
- **Font sizes in Slides** — sizes and letter spacing show in points, so a 44 pt PowerPoint title reads 44. The stroke width is a number you type, in Slides and in Vector
- **Sizes in Docs** — an image's width and the size shown while you resize a picture or chart are in centimeters
- **Vector downloads** — File › Download › **SVG image** draws the SVG in your browser, with its text as real text. Drive and the command palette offer a drawing as PDF only
- **Large workbooks** — an Excel file with many sheets, rows or merged cells imports as long as the file fits Eigen's size limits
- **Password-protected files** — an Excel or PowerPoint import tells you the file has a password, and to remove it there, as a Word import does
- **Menus** — right-click and ⋮ menus order their items the same way in every app. In every menu, Delete comes last and in red
- **Choices in menus** — where you pick one of several options, the submenu shows a check next to the current one
- **Right-click menus** — shapes and pictures in Slides and Vector get more of their actions in the right-click menu. In Docs, tables, pictures, charts and equations get a right-click menu of their own
- **Accent colors** — calendars, labels, collaborators' cursors and charts take their colors in a new order, starting with Eigen's pink. Neighboring colors are easy to tell apart, also for color-blind readers
- **Clear formatting** — in Docs it keeps comments and links, and ⌘\ runs it
- **Server memory** — an open document's live connection holds about 8 KB of the server's memory while idle, where it held about 189 KB

### Fixed

- **Access** — when someone changes your access to a document you have open in Docs, the editor turns read-only or editable at once. This holds for a change on a folder above it or on its drive too
- **Team drives** — edits made in an open document stay saved when an admin gives its team drive new storage or turns the drive off
- **Settings** — two settings changes saved at the same moment both stick, and neither shows an error
- **Links in Docs** — a collaborator's edit or an undo no longer turns a file name like plan.md into a link
- **Wrapped images in Docs** — a wrapped image leaves room for the text and lists beside it
- **Tables in Word downloads** — a table you download as Word and import again keeps its column widths
- **Copying from Sheets** — cells you paste into another app keep their rows and columns
- **Pasting in Sheets** — a pasted cell keeps its font, or takes the closest one Eigen has
- **Keys in Sheets** — Tab and Ctrl+arrow move the way they do in Excel and Google Sheets
- **Mixed formatting in Sheets** — a cell with more than one format in its text, such as one bold word, counts in sorting, filters and formulas
- **Formulas in Sheets** — INDEX, TEXT, FIND, SEARCH and a skipped argument, as in SUM(1,,2), give the answers Excel gives. Insert function and autocomplete offer only functions that calculate
- **Newer Excel functions** — IFS, IFNA, XLOOKUP and Excel's other newer functions in an imported file calculate, where they failed. An Excel download writes them so Excel calculates them too
- **Images in Sheets** — Delete removes a selected image, and an image that failed to load can be selected and deleted too
- **Hidden sheets in downloads** — a web page or PDF download of a spreadsheet leaves out its hidden sheets, as Excel prints them
- **Empty sheets in downloads** — an empty tab prints no blank page
- **Slides and Vector PDFs** — a PDF of a deck or a drawing prints all of its text and every see-through shape
- **Blank lines in text boxes** — a blank line in a Slides or Vector text box keeps its height in downloads and previews
- **Dragging shapes** — in Slides and Vector, dragging a shape moves it even while text on the page is selected, instead of dragging that text
- **Renaming and moving** — on local storage, a rename or move that fails leaves the file under its old name, instead of out of reach. An upload waiting behind a rename no longer writes over the renamed file
- **Trash on local storage** — a trash or restore that failed or was cut short by a crash finishes when you try it again, instead of leaving the file out of reach
- **Restoring while the Trash empties** — a file you restore while the Trash is being emptied either comes back or is reported gone. It is never reported restored and then deleted
- **Emptying the Trash** — finishes when it holds a folder and items trashed from inside it, instead of stopping halfway
- **Expired trash on S3** — clearing it out leaves no deleted files behind in the S3 bucket, even when the drive shuts down midway
- **Trashing an open document** — someone who opens a document while you trash it waits and then finds it in the Trash, instead of typing edits that are lost
- **Restoring a chat** — a chat in the trash restores with all its messages, even after someone tried to open it there
- **Sharing trashed items** — an item in the trash is closed to everyone you shared it with, and nobody can share it on from there. Restoring it gives them the same access again
- **Adding to a folder being trashed** — a file you create, upload, copy or move into a folder while someone trashes it is refused as not found. It no longer stays live inside the trashed folder
- **Deleting a folder for good** — also takes the items you trashed from inside it off every open Trash view, and tells the people who watched them
- **Shared with me after a failed trash** — a trash that fails, such as when storage is down, leaves the item in your collaborators' **Shared with me**
- **Removing someone from an item** — someone you remove from an item while it is renamed or restored stays removed from their **Shared with me**
- **Moving a shared item** — moving an item needs edit access to the folder it leaves, as renaming it does. Someone who can edit only the item can't take it out of your folder
- **WebDAV** — a file or folder you have no access to answers the same as one that doesn't exist, so nobody can guess the names in your drive
- **Guests** — a guest can't send mail to a file's collaborators, as a guest can't share. The File menu and Drive don't offer them **Email collaborators**
- **Copying documents** — opening a copy of a document before the copy is done waits for it. The copy then finishes with all of its content, instead of stopping halfway with an empty document
- **Uploads of one name at once** — two files of one name created in one folder at the same moment, such as two uploads, keep the first file's contents on local storage. The second is refused as a duplicate
- **Uploads on S3** — a file added to a folder someone deletes for good at that moment is refused as not found, and leaves nothing behind in storage
- **Folder sizes** — a folder shows the right size after two moves of a file in it at the same moment
- **Large files** — a file too large for the server's memory to import, export, preview or index is refused, instead of taking the server down
- **Looking up a calendar** — the calendar of a guest, of the organization or of an account that doesn't exist answers that you have no access, so it neither fails with a server error nor tells which accounts exist
- **Excel theme colors** — a lighter or darker shade of a theme color, such as Text 2, Lighter 40%, comes into Sheets in the color Excel shows. A file you imported before keeps its old colors until you import it again
- **Very large spreadsheets** — a web page or PDF download of a spreadsheet draws up to 250,000 cells in tab order, instead of failing. Sheets past that are cut short or left out, and a PDF of a very large spreadsheet can still fail
- **Merged cells in spreadsheet downloads** — a merged cell over a hidden row or column keeps the columns in line, in previews too, and shows its text and outer border even when its first or last row or column is hidden
- **Long code blocks** — a Docs code block longer than about 65,000 characters, with no language set, downloads at once without syntax colors, instead of stalling the export

## [0.3.3] - 2026-10-13

Eigen reads and writes Word files itself, and Docs gets Google Docs' menus, with page breaks, Title and Subtitle, small caps, word count and resizable table columns. The update migrates each user's mail index, and an older version can't open the migrated one. To go back, run `./eigen rollback` right after the update, or later `./eigen restore` with the `server-pre-update-` backup that `./eigen rollback --help` lists. Reload open documents after the update: a tab still on 0.3.2 deletes the page breaks, titles and subtitles it receives.

### Added

- **Menus in Docs** — Format and Insert are always on screen when you can edit, with the submenus Google Docs has. Edit and Tools join them
- **Page breaks** — Insert → **Page break** or ⌘Enter starts a new page in print, PDF and Word, and a Word file's page breaks come in
- **Paragraph styles** — Title, Subtitle, Heading 5 and Heading 6. They survive a trip to Word and back
- **All caps and Small caps** — under Format → Text, ⌘⇧A for all caps. PDF, Word and paste keep them
- **Word count** — Tools → **Word count** or ⌘⇧C, for viewers too
- **Lists and alignment** — five numbered styles and **Restart numbering** under Format → Bullets and numbering, and **Justified** in the Align menu (⌘⇧J)
- **Tables and images** — drag a column border to resize it, or **Distribute columns**. The Image panel has a Width field, and Shift+arrows resize a selected image
- **Page setup** — File → **Page setup…** shows the page every document uses: A4 with 2 cm margins
- **Images in mail** — a message opens without the images it would load from the internet, so its sender can't tell when you read it. **Load images** shows them for that message
- **Command palette** — ⌘K offers **Download as** in each format of the open document's File → Download menu
- **Access requests to a team** — a request for a team's drive reaches the team's members, by notification and email, unless **Notify members** is off on the team's Admin page

### Changed

- **Word export** — fonts are embedded, and figures keep their wrap and caption, lists their start and style, along with task boxes, code blocks, quotes, page breaks and pasted images. Images go in as PNG or JPEG, without their EXIF data
- **Word import** — SmartArt text and chart titles come in, East Asian and right-to-left text gets its fonts, wide tables fit the page, and a password-protected file says so. Imported images count toward the drive's storage
- **Docs toolbar** — the icon row folds into the menus as the window narrows. Strikethrough, code, superscript, subscript, quote, line and table live in the menus
- **Docs look** — Heading 5 and 6 draw in Google's grey at body size, Heading 6 in italics. The page stays light in dark mode, in quick look and thumbnails too
- **Copy and paste in Docs** — a paste from another document keeps its formatting and images and drops its comments. A pasted font like Georgia becomes the bundled one
- **Large workbooks** — a workbook with more than 10,000 merged ranges, 500 sheets or about 2 million rows is refused as too large
- **Notifications** — the bell keeps every unread notification, not only those among the newest 50. The new-mail notification goes read once the inbox has no unread mail
- **Replies in Mail** — a reply marks the message it answers as answered, also when sent later from Drafts, and the mail list shows a reply arrow. A reply or forward quotes the text and links, never the images
- **Guests of one occurrence** — removing every guest from one occurrence of a series keeps the series' guests, and the event dialog says so. To leave them out, remove that occurrence
- **Editing contacts** — when a contact changes elsewhere while you edit it, the form keeps your edits and offers **Reload**. A label name takes at most 100 characters
- **Limits** — WebDAV stores at most 64 KB of properties and 32 locks per file, and a chunked WebDAV upload stops at the max upload size and at what is left of the drive. One share request adds at most 100 people
- **Server settings** — **Max Upload** stops at 1023 MB, since a larger upload was refused anyway. A **Trash Retention** of 0 keeps deleted files until the Trash is emptied
- **Storage quotas** — a drive has one limit, whoever uploads into it: its owner's team overrides raise it, never the uploader's
- **Guests in Admin** — the Guests page shows each guest's name, email and when they were last active
- **Mail ports** — 25, 465, 587 and 993 listen on IPv4 only. 465 and 587 allow 20 sign-in attempts and 60 messages a minute per client IP
- **S3 reads** — a read retries three times on throttling or a server error before it fails
- **Deleting a user** — also deletes the safety copies a restore left of their data, and their files in S3 buckets. A second server restored from a backup of this one must never run on the same bucket
- **`./eigen update`** — makes a Full backup first, without asking, when a release migrates a database a Light backup leaves out. `./eigen stop` waits for a running backup and its upload
- **`./eigen rollback`** — its `--help`, and its refusal when there is nothing to roll back, list the kept pre-update backups
- **Docker image** — the API image is about 340 MB smaller. A source install needs WeasyPrint 68 or later for PDF export

### Fixed

- **PDF export** — bold text and headings print bold, a centered figure stays centered, a numbered list keeps its start number and a colored link its color, and an open task under a done one is no longer struck through
- **Docs editing** — lettered and roman lists draw again, the toolbar follows the cursor, a selected image drags again, the Image panel stays open while you use it, and **Replace image** no longer replaces another figure
- **Safari** — a document or board no longer reconnects without end and never loads
- **Saving files** — on local storage, a file created in a just-deleted folder no longer overwrites its namesake at the drive's root. A save into a just-trashed file is refused, and the second of two saves from one version gets a conflict
- **Calendar invitations** — an occurrence without a guest list of its own goes out with the series' guests. Cancelling or deleting a moved occurrence cancels its moved time for its guests, and putting a cancelled occurrence back sends no cancellation
- **Shared calendars** — someone the owner shared a calendar with for editing can edit the owner's own events, and an event a member organized on a team calendar stays editable
- **Backups** — a restore gives each mail message its own date again. An item whose name a file cannot have is left out with a warning instead of failing the backup. Verify warnings show on the backup's row in Admin
- **Mail list and attachments** — a row in Sent names the recipient instead of you, an attachment loads right after a mail app changes the message's flags, and an HTML mail's preview line no longer shows a tracking-pixel address
- **Selecting in lists** — dragging a row that is not selected drags that row, and Space and Enter after Select All act on the top selected row
- **Previews** — an image no longer flashes a checkerboard before the full image, an `.eml` quick look keeps the message's layout, and an `.ics` with too many events is refused
- **Missing images** — an image in a document or sheet whose file is gone shows as missing, and a Word import's images load on S3 without a reload
- **Keyboard** — Escape in a suggestion list inside a dialog closes only the list, and ⌘P with nothing to print prints the page
- **Asking for access** — a guest who opens a file they cannot see is told to ask the owner, and an access request mails the owner at most once an hour
- **Desktop and calendar apps** — Finder can save into a full drive over WebDAV, a WebDAV property change with a refused part saves nothing, and a calendar app asking for one event by its UID gets that event
- **Recovery** — `./eigen restart` repairs the launcher after an interrupted update, edits recovered after an unclean shutdown get a version, and restoring a spreadsheet version saved in an older format is refused instead of locking its editors
- **Small fixes** — chat scrollback no longer skips messages sent in the same second, an imported vCard with your address no longer becomes your own card, and a malformed stickies column no longer breaks the board
- **Storage with mail off** — a user's kept mail still counts toward their storage

### Security

- **Mail relay** — port 25 trusted the Docker network's gateway, which the host, Docker Desktop, rootless Docker and every IPv6 client arrive from. Such a client could send mail without a login and get it DKIM-signed for your domain
- **Sending from the host** — a program on the host that sends through `localhost:25` gets "Relay access denied": send through 587 with a login
- **Team mounts** — only team admins see a team's mount settings, S3 secret included, where every member could
- **PDF export** — a link in a document can no longer make the server fetch a URL or a local file into the PDF
- **Exports and previews** — HTML exports carry a Content-Security-Policy, an SVG can no longer make Firefox load outside URLs, and a sheet cell's color can no longer inject CSS
- **Chat search** — Drive search no longer holds the text of chat whispers
- **Imports** — a small crafted `.docx` or `.xlsx` can no longer take gigabytes of memory or minutes of CPU, and a slow SVG can no longer hold a thumbnail worker

## [0.3.2] - 2026-10-05

Fixes from a restore drill, and the same edge spacing across the apps. An install still on 0.3.0 updates to 0.3.1 first: `./eigen update 0.3.1`, then `./eigen update`.

### Changed

- **Spacing** — lists, toolbars and panes keep the same space at their edges, more of it from tablet size up, so dates and menus clear the scrollbar. The sidebar and the app switcher keep less, and Contacts' letters sit over the avatars
- **Setup wizard** — **Complete Setup** stays clickable, so the browser names a missing field. Each storage choice says what it means, and the sender name shows the organization name until you type one
- **Creating users in Admin** — a user created on the Users page joins the team named after the organization and gets what was shared with it. The button reads **Create User**
- **Editing `.env.production`** — `./eigen restart` picks up an edit made while Eigen runs. Until then, `./eigen update` and `./eigen backup` refuse, since the backup would hold the old file

### Fixed

- **Enter in a new mail** — Enter in To, Cc, Bcc or Subject no longer sends the mail. In Subject it moves on to the message
- **Modified time in Drive** — opening a document without editing it leaves its Modified time alone
- **Setup** — files go under the S3 prefix you set instead of the bucket's root, and **Go to Login** opens the sign-in page
- **Rollback** — the backup `./eigen rollback` restores is kept when it was made with warnings
- **Restore** — it offers to delete what it kept aside only when it kept something. The installer, run with `restore` in a folder that already has an install, tells you to run `./eigen restore` there
- **Small fixes** — the landing page no longer logs a Content-Security-Policy error, an IMAP or DAV sign-in with the account password no longer logs an API key error, and update notes show links as text

## [0.3.1] - 2026-10-02

Whole-server backup and restore. Eigen backs up the whole server every night while it runs, can copy each backup to a bucket of its own, and puts one back with `./eigen restore`, on the same machine or a new one. The steps are in the help center's [Self-hosting section](https://eigen.is/support/self-hosting/get-started). Close every open document before you update from 0.3.0: an edit that has not reached the server is lost, offline edits included.

### Added

- **Nightly whole-server backup** — the owner turns it on in Settings → Backups: every user and team, the settings and databases, `.env.production` and the mail keys, newest seven kept. **Back up now** makes one by hand
- **Backup bucket** — each backup can also go to a private S3 bucket of its own. Keep its keys off the server: a new machine starts from them
- **Backup alerts** — the owner is notified, and `./eigen status` shows it, when a backup fails, misses the bucket or has warnings. A user or team with files gone from storage is backed up without them
- **Restore** — `./eigen restore <backup>` puts a server backup back and keeps the old data aside. On a new machine, run `curl -fsSL https://eigen.is/install | sh -s -- restore <backup>`. Settings → Backups shows both commands
- **Restoring one user or team** — from their Admin page, out of a server backup
- **Images in documents** — **Download original image** on every image in docs, sheets, slides and vector, for viewers too. Images in documents take comments
- **Font licenses** — the licenses page lists the bundled fonts with their OFL 1.1 text

### Changed

- **Backups (breaking)** — `./eigen backup` writes to `backups/` instead of `snapshots/` and needs Eigen running: drop any cron step that stops Eigen, and drop `--keep`, which makes no backup. Snapshots in `snapshots/` no longer restore
- **Update and rollback** — `./eigen update` backs up first and refuses while Eigen is stopped. `./eigen rollback` puts that backup back with its version. After a restore, open tabs reload once
- **Setup** — answer the mail domain question with the domain you already have email on. With mail off and no relay, setup warns that sign-in codes and invitations cannot go out
- **Mail containers** — Dovecot and Postfix warn instead of failing when they cannot share the TLS or DKIM key with group 1000. The DKIM record prints on one line
- **`.env.production`** — becomes mode 0640 for group 1000, so a backup can hold it
- **Slide menu** — a slide menu on each thumbnail and on empty canvas replaces the + button. `9` opens the image picker in slides and vector
- **Imports and exports** — every one shows a progress dialog
- **Mail list** — the list takes the full width while no mail is open
- **Guests in chat** — a guest can no longer invite people to a chat

### Fixed

- **Backups** — a file renamed, moved, trashed or deleted during a backup no longer fails it, and **Verify** passes such a backup
- **Storage** — a save that races a folder rename is no longer lost, a stalled S3 bucket times out, and a document whose stored data is gone says so and offers version history
- **Sending mail** — a send with no recipients says "Add at least one recipient" and keeps the draft open. A link to a deleted mail says "Email not found"
- **Copy and paste** — a pasted image loads in docs and sheets, a vector or slides text box keeps its fonts in docs, and a refused copy says why
- **Previews** — a text file over 1 MiB says it is too large instead of spinning, a `.vcf`, `.ics` or `.eml` stored as text opens, and quick look keeps its keys over a stickies card
- **Uploads** — WebDAV holds an upload to the max upload size, and the help center's nginx snippet no longer caps uploads at 1 MB
- **Small fixes** — a resolved comment thread stays resolved, Postfix waits for its certificate on a first boot, and a sheet viewer gets no hand cursor over a dropdown it cannot use

## [0.3.0] - 2026-09-25

Self-hosting release. Eigen installs from prebuilt images with one line, and the `./eigen` launcher updates, rolls back and backs up the server. Slides use the same canvas as eigen|vector⟩. Mail, calendar and contacts keep exactly what your mail, calendar and contacts apps write, and `.eml`, `.ics` and `.vcf` files open and import wherever a file shows up. The findings of the September security audit are fixed.

**Data from 0.2.0 (breaking)** — calendars, contacts, slides and vector drawings don't carry their data over. Events and contact books are dropped, decks open empty, and drawings lose their plain text and fills.

### Added

- **One-line install** — `curl -fsSL https://eigen.is/install | sh` downloads the `./eigen` launcher and runs setup, on any host with Docker and Compose. Setup explains its questions, lists the DNS records you need, and ends with a one-time link to the wizard
- **Release images** — five images on GHCR, for amd64 and arm64, pinned by digest in `.env.production`. The DNS resolver is Eigen's own unbound image
- **`./eigen update`** — downloads while Eigen runs, takes a snapshot and switches. For a breaking release it shows the notes and asks first. `./eigen update main` follows the main branch, for people who develop Eigen
- **`./eigen` launcher** — `rollback` goes back one update, and `status`, `logs`, `restart`, `stop` and `reset-password` do what they say
- **Whole-server snapshots** — `./eigen backup` saves the server to `snapshots/`, in full or light (databases and settings only), and keeps the last three of each. `./eigen restore` swaps one in and keeps the old data aside
- **Backup per user or team** — the admin Users and Teams pages back up one user or team to a verified archive without downtime, and verify, download, upload and restore it. A restore keeps the old data aside
- **Admin settings** — the organization name, a Server section with version, disk and certificate, and a Mail section with the system sender, **Relay sends as users** and **Send test mail**. Admin Users lists past 100 members
- **Slides on the drawing canvas** — every drawing element works on a slide: shapes, images, rich text, freehand, lines and arrows. Text is edited in place, a box grows with its text, and the slide always fits the window
- **Slide properties** — the properties panel offers gradient fills, corners, padding, typography and opacity. With nothing selected it sets the background for this slide, this and following, or all
- **Comments, search and presenting in Slides** — comments anchor to elements, `⌘F` searches text, and presence shows which slide each person is on. Links in present mode open in a new tab without advancing the deck
- **Quick look for every file** — Drive items and the attachments in mail, chat and cards open in the same quick look with the same action menu. An attachment previews next to the message's other parts, and a mailed video seeks
- **Mail and contact files** — an `.eml` opens as the message it holds and imports into the inbox, and a `.vcf` previews as its contacts and imports into Contacts. `.eml`, `.ics` and `.vcf` carry their app's icon in Drive
- **Calendar files** — an `.ics` opens as its events and imports into a calendar you own or a team calendar, from Drive, a mail or the calendar sidebar. Each calendar exports as one `.ics`
- **Contact import and export** — Export vCard on any selection, and Import contacts and Export all contacts in the toolbar
- **Mail folders and addresses** — folders a mail app created appear under Folders, and a lone `from:` or `to:` filter searches on its own. `postmaster@`, `abuse@` and `noreply@` deliver to the org admins instead of bouncing
- **Calendar apps** — a calendar app can delete a calendar, and Integrations lists one address per calendar, as Thunderbird subscribes per calendar
- **Offline indicator** — every collaborative editor shows when you are offline or the server's storage is out, and asks before you leave with edits that have not reached the server
- **Images and imports in Sheets** — floating images appear in exports and previews. A progress dialog stays up while an Excel or Word file imports
- **Hand-drawn style** — image and text boxes on the canvas draw in the same hand-drawn style as shapes
- **Keyboard** — Delete and Backspace act on the selection in Mail, Contacts and Drive, and document shortcuts pause while a dialog is open
- **Help center** — 25 new articles and a Vector section, with Support links in the app switcher and on the Space landing page
- **Demo** — sample mail with real attachments and contact cards, chats and comments that link the documents they talk about, and the Mail app stays on without hosted mail

### Changed

- **Calendar and contacts storage (breaking)** — events and cards are kept exactly as your calendar or contacts app wrote them. Calendar data counts toward your storage. Existing data is not converted
- **Running without hosted mail** — the Mail app and its settings disappear. One set of `SMTP_RELAY_*` keys sends mail either way: Postfix relays through it with hosted mail, Eigen sends through it without
- **Owner-only administration** — only the owner sees server settings, onboarding, guest access, the waitlist and the S3 secret. The owner cannot be deleted. The wizard no longer asks for a domain
- **eigen|vector⟩** — text elements are rich text. Shapes get gradient fills, true rounded corners and an optional border. Arrows dock on a shape's real outline. Phones open a drawing view-only
- **Canvas editing** — a run of nudges is one undo step, and so is a typed panel value. The aspect-ratio lock is remembered per element. Copy and paste between apps keep text as text
- **Numbers in Sheets** — every number shows the way Excel's General format shows it: no rounding noise, long values cut to 11 characters, scientific notation past that. A typed number is stored as a number, and a copy keeps full precision
- **Paste, fill and rules in Sheets** — pasted text is read like typed input, `Ctrl+D` and `Ctrl+R` copy the whole source cell, and conditional-format rules follow Excel on case and blanks, an imported rule staying one rule. Exports match the screen
- **Sharing** — deleting an item shared directly with you leaves the share instead of trashing the owner's copy
- **Activity** — a team shows its name instead of an id, links inside content open a new tab, and a file's creation and share rows are kept without an age cap
- **Mail delivery** — a message with thousands of addresses gets its links instantly. Every mail is flushed to disk as it is written. Junk is labeled Spam
- **Wording** — American English, and dates read day-month-year

### Fixed

- **Calendar series** — an "all events" edit from a later occurrence shifts the series instead of moving it, a series edit reaches every override, a moved occurrence shows in its new week, and one occurrence deletes on one confirm
- **Calendar invitations** — an edit of one occurrence reaches guests as that occurrence, a new guest gets the series' exceptions, and an event you organize is never locked as someone else's invitation
- **Calendar time zones** — Windows zone names resolve, conversions near DST are correct, and an event without a zone shows in your own
- **Contacts** — editing one value keeps its label, a duplicate card is refused with the holder's name, and one damaged card no longer blocks the address book
- **Mail** — drafts keep nameless attachments and attached invites, a folder a mail app recreates gets live updates again, a message opened from a notification gets read, and a delivery no longer fails on a file system that refuses a directory fsync
- **Formulas across sheets** — inserting or deleting rows in one sheet no longer shifts formulas on the others, whole-column ranges survive a shift, and every edit recalculates its dependents
- **Formula results** — errors pass through operators and comparisons, an overflow gives `#NUM!`, `TEXT` works, and dates no longer land a day early west of Greenwich
- **Sheets editing** — fills shift formulas correctly and never write into a merged cell, switching sheets closes the editor, and the row and column limits match their message
- **Arrows and images on the canvas** — moving a shape re-docks both ends of its arrows, and a missing image draws a placeholder
- **Collaboration** — opening a document on slow storage says so and retries calmly, and large documents sync over slow links
- **Drive** — a copy keeps its thumbnail, a read-only shared folder no longer offers actions it cannot do, and long copies no longer time out and duplicate the tree on retry
- **WebDAV** — moving an item onto itself is refused instead of deleting it, and malformed requests get a 400
- **PDF timeouts** — a PDF render that hits its time limit returns an error instead of an empty reply
- **Server** — a second API on the same data folder refuses to start, a session started right after setup survives a restart, and sign-in retries a missed organization join
- **Rate limits** — the `static` gateway passes on the real client IP, so rate limits apply per visitor

### Security

- **Audit of 2026-09-06** — every code-level finding is fixed. Self-registration is closed unless open signup is on, comment descriptions and sheet paste are sanitized, previews go through the export sanitizer, and HTML mail loses `<form>`
- **Serving files safely** — WebDAV and mail parts are served with `nosniff` and a sandbox CSP, ffmpeg runs with a protocol whitelist, and presence updates are bounded and bound to the session
- **Emailed invitations** — an invitation reaches your calendar only from a sender whose DKIM signature Eigen verified itself
- **Headers and trust** — every app carries a Content-Security-Policy, the edge sends the security headers, and the mail stack trusts only `EIGEN_SUBNET`
- **Setup and relay** — the wizard runs only from a one-time link, relay credentials require STARTTLS, and admin impersonation is disabled
- **Dependencies** — DOMPurify, markdown-it, linkify-it and xmldom patched; nodemailer 10, sharp 0.35, better-auth 1.7

## [0.2.0] - 2026-09-02

Drawing, contacts sync, and hardening release. Eigen gains a new app, eigen|vector⟩, a collaborative whiteboard heavily inspired by Excalidraw's impressive work. Contacts sync with phones and desktops the way calendars already do. Mail reads messages with its own parser, sends each recipient a personal document link, and has a hardened outgoing relay after an abuse incident. Every collaborative editor shares one way to load and save, copy and paste, show live cursors and draw.

### Added

- **eigen|vector⟩** — a new collaborative whiteboard app: shapes, freehand strokes with pen pressure, lines, text and images. It has an eraser, snap lines with align and distribute, live cursors, comments, an activity panel, and tuning for touch and stylus
- **Arrows in eigen|vector⟩** — arrows stay bound to the shapes they connect, curved by default, with elbow routing, pinnable segments, heads and labels
- **Drawings in other apps** — drawings export to SVG and PDF, show up in Drive previews and search, and paste into other apps as real images
- **Contacts sync** — iOS, macOS, Thunderbird and other CardDAV apps sync contacts two-way, under `/dav/addressbooks`. Apple apps edit in place, vCard 4.0 uploads work, labels round-trip as categories, and contact photos become avatars
- **Contacts sync setup** — the Integrations page shows a CardDAV card next to CalDAV, a help article walks through each device, and the setup guide lists the `_carddavs._tcp` and `_caldavs._tcp` DNS records for autodiscovery
- **Editing contacts** — edit a card straight from the context menu, select several contacts and email or chat with them at once, and the form shows what's wrong and marks only the required fields
- **Sending a document link** — the share-and-send dialog lists the linked files, gives the recipients read access when you send, and writes each recipient a personal link. When some recipients fail, Eigen tells you which
- **Replies in other mail apps** — outgoing mail carries the headers other mail apps need, so replies thread correctly everywhere
- **Users in Admin** — a full-width table with each user's storage use and last sign-in, a guests-only filter, drag-to-team and multi-select. Orphaned accounts show in the same list
- **S3 bucket safety** — one click on the Admin S3 storage card turns on bucket versioning and a lifecycle rule with safe defaults. The retention period stays editable afterwards
- **Sorting in Drive** — sort by name, date or size from the column headers. Folders and documents show their real size. Folders group at the top only when you sort by name
- **Tick boxes in Sheets** — from the Insert menu and the cell's right-click menu, also for a whole column, limited to the rows that hold data
- **Dropdowns and booleans in Sheets** — `Alt+Down` opens a cell's dropdown list, and the data-validation hint shows as a card. Imported Excel booleans show as `TRUE` and `FALSE`
- **Editing slides** — live cursors and presence on the canvas, a right-click object menu, an aspect-ratio lock and W×H resize pill, and Alt-drag to duplicate
- **Demo** — the demo instance ships a hand-drawn festival site plan in the vector app

### Changed

- **Sheets border storage (breaking)** — a sheet given borders over a range from the toolbar before this release opens blank and read-only with an error banner, and is not overwritten. There is no migration. Other sheets open as before
- **Borders in Sheets** — borders are stored per cell, so two people bordering different cells end up with the same sheet, and toolbar borders survive HTML export and previews
- **Docs, Slides, Stickies and Vector work alike** — they share undo, box selection, keyboard shortcuts, live cursors, dropping files, the properties panel, and copy and paste. Pasting between apps keeps the real aspect ratio, one undo step per paste
- **Selection look** — a thinner selection ring and dashed group bounds across all canvas apps, matching other people's selection rings
- **Reading mail** — Eigen reads mail with its own parser, tested against real-world emails. Address groups are spelled out in reply-all and in the header rows, and the message body reads left-aligned at one width
- **Sending mail** — an empty message is refused instead of going out as "(No subject)", cleared recipients stay cleared when a draft is reopened, and the send button shows it's busy while Eigen checks who can open the linked files
- **Handles and pickers in Sheets** — row and column resize is exact, the selection's move band and fill handle are easier to grab, the range picker sits under its cell, and the dropdown chevron always shows. Conditional-format rules have readable names
- **Calendar apps** — Apple's calendar apps edit events in place instead of creating duplicates. A calendar an app creates gets the address the app chose, a sync token ahead of the calendar is refused, and the well-known DAV redirects work
- **Thumbnails** — animated images take their first frame, oversized images are skipped instead of exhausting the server, and thumbnail jobs no longer share temporary files
- **Docs** — pasted prose keeps its alignment, and the toolbar menus share one shell with slides and vector
- **Server start** — a database newer than the running version is refused instead of opened, and a wrong data-dir argument fails with a clear error

### Fixed

- **Formulas and shortcuts in Sheets** — `IFERROR` catches errors from operators too, as in `IFERROR(1/0, 0)`. `TRUE`, `FALSE` and `NULL` work in any case, `F4` keeps cycling on absolute whole-row ranges, and `Ctrl+Shift+F` stays in the workbook you pressed it in
- **Filters and tick boxes in Sheets** — hidden columns get no filter buttons, formula rules stop at the last row, a tick box no longer hides values it doesn't know or toggles while you type a formula, and an invalid validation rule is refused
- **Showing sheets** — text in cells, formulas and sheet names is escaped before the grid draws it, and a sheet that fails to load says so instead of showing a blank grid
- **Mail** — escaped characters in a mail's plain text decode correctly, space freed by deleting mail counts toward your quota right away, the draft stays editable when you cancel share-and-send, and the email header stays full width on wide screens
- **Calendar sync** — a deleted event that's created again syncs instead of staying deleted, and an invitation received again or an event moved back shows up again. Calendar apps notice a received invitation, and an app asking for one event gets it
- **Contact forms** — birthdays keep the picked date in every timezone, and saving a form someone else changed meanwhile is refused. A duplicate label name is refused, and a failed photo upload fails the save instead of clearing the photo
- **Drive** — copying to a media folder keeps its partial successes, and a missing app URL no longer white-screens the app
- **Stickies cards** — a card with only a title keeps room for a description, and a card's light edge shows only where the card is visible
- **Long names in Admin** — long names and emails truncate in person lists instead of overflowing
- **Server writes** — a failed write leaves no temporary file behind, a finished write survives a crash, and databases close cleanly
- **Docker** — a dev API on the host's port 8000 no longer conflicts with the Docker stack

### Security

- **Outbound mail relay** — hardened after the abuse incident of 2026-08-31: a signed-in sender may only send as themselves, and failed logins count toward the per-IP limit. The organization owner is notified when outgoing mail backs up in the queue
- **fail2ban** — a fail2ban filter and jail ship with the Docker stack and catch failed mail logins, and `update.sh` turns them back on after a rebuild
- **Input limits** — CalDAV and CardDAV requests have a size limit, 5 MiB for a card. Every email field has a limit, and the files linked in a sent mail are capped and counted once. vCards and DAV requests refuse control characters
- **SVG serving** — a drawing's SVG carries its images inside it, safely, and an image named in a document only loads for the document it belongs to
- **Access checks** — sharing a link by email skips addresses that can't be given access, and another account with the same email can't claim yours
- **Conditional writes** — a contact form opened before someone else's change can't overwrite it

## [0.1.1] - 2026-08-13

Mobile and reliability release. Every app works on a phone, with column navigation and back arrows, touch context menus, collapsing toolbars, and comment and activity panels on small screens. Previews, exports and imports run apart from the rest of the server with hard time limits, spreadsheet exports are about ten times faster, and slow-loading documents no longer spiral into reconnect loops.

### Added

- **Eigen on a phone** — every app works on a phone, with column navigation and a back arrow in every app. Calendar event and Stickies card dialogs fit a phone's width
- **Toolbars on a phone** — toolbars fold their controls into a ⋮ menu, such as sharing, calendar views, Drive sort and view, and the Mail shortcuts cheat sheet. Submenus open as pages of their own
- **Long-press menus** — long-press opens the context menu everywhere right-click does, such as Drive rows and tiles, chat messages, Stickies cards and slide thumbnails. Action icons that appear on hover stay visible on touch screens
- **Drive on touch** — each Drive row gets a ⋮ menu, and the details pane gets Move, Copy and Duplicate. Move to trash asks first on touch devices
- **Comments and activity on mobile** — Docs, Sheets and Slides show their comments and activity panels on small screens: over the editor on a phone, beside it from tablet width up. Docs adds Comment to the mobile Insert menu
- **Drive quick look** — press `Space` to open and close a preview of the selected file, and step through the list with the arrow keys while it is open
- **Leaving a presentation** — presentation mode briefly shows an exit button, so you can leave a presentation by touch

### Changed

- **Reliability** — previews, exports (HTML, PDF, XLSX, DOCX), imports (XLSX, DOCX) and search indexing each run separately with a time limit, so one huge or broken file can't stall the server. A stuck job is stopped and reported
- **Large sheets** — exporting a large spreadsheet to HTML or PDF is about ten times faster, and the file a fraction of the size. Inserting rows and columns, filtering and copying are faster too
- **Sheet previews** — previews and search read stored values instead of recalculating every formula, so a sheet full of formulas can't time out its preview. Sheets are saved in a smaller format that opens faster on a slow connection
- **Opening documents** — a document that takes long to load, such as a huge spreadsheet on a cold server, shows progress instead of reconnecting over and over. A document you just closed stays loaded for a minute, so reopening it is instant
- **Converting Office files** — converting an `.xlsx` or `.docx` into an Eigen document shows a progress dialog, and finishes on the server even if you navigate away
- **App icon** — a redesigned, bolder app icon, including the Safari pinned-tab icon

### Fixed

- **Dark mode** — the document page, the slides canvas and the sheets formula bar always stay light, so content reads the way it prints
- **Printing** — printed documents no longer show collaborator cursors, selections, search highlights, or comment markers
- **Mail on a phone** — wide HTML emails scale to fit on a phone instead of overflowing
- **Reading mail** — message bodies use the app's font, and a calendar invitation that fails to load says so. Actions on several messages report exactly what succeeded, and the list no longer takes keyboard focus while the composer is open
- **Moving events** — moving an event to another calendar happens in one step, and asks first when the move would lose data
- **Event dates** — the edit dialog's repeat options no longer shift the start date by a day in some timezones, and all-day date fields stay readable on narrow screens
- **Viewers in Sheets** — viewers can't edit through menus or shortcuts, and they see rows and columns that others insert or delete without a reload
- **Menus and panels in Sheets** — color pickers in menus are submenus and no longer type into the grid. The grid resizes when a side panel opens, and headers, sheet tabs and pickers work by keyboard and touch
- **Presenting in Slides** — editing shortcuts no longer reach the deck while presenting, and slide thumbnails on mobile are view-only
- **Chat** — with a mouse, messages show their action icons on hover again (on touch, long-press keeps its menu), and guests no longer see a storage bar
- **Text editor and trash in Drive** — Cancel in the inline text editor asks before discarding unsaved changes, and deleting a selection that spans your drive and a team drive moves every item to trash
- **Dialogs** — confirmation dialogs for delete, move and save wait for their action to finish, and show a failure instead of closing early
- **Importing a .docx again** — importing a `.docx` a second time updates its images instead of failing
- **Accessibility** — comment color and assignee pickers work by keyboard, and chat, contact, and slide-object actions are reachable by touch
- **Landing page** — a rejected waitlist signup no longer locks the join form, and social-media link previews use the server's real domain
- **Installed app** — navigation between apps works when Eigen is installed to the home screen or dock as a web app

### Security

- **Word imports** — a `.docx` file is refused when it unpacks to more than a set size, and write permission is checked again when an import finishes, not only when it starts

## [0.1.0] - 2026-07-19

Search, mail and collaboration release. Every editor gets find and replace, and Drive search looks inside files. Mail is much faster, with Gmail-style keyboard shortcuts. Comments can be assigned, the editors show live activity, Drive gets a grid view and chats start from a guided wizard. Also team avatars, a public demo, a monochrome dark theme, and the fixes from two security audits.

### Added

- **Find and replace** — press `Mod+F` in Docs, Sheets, Slides, Stickies or Drive's text editor for a find bar that highlights matches and steps through them. `Mod+Alt+F` opens replace and replace all, which keeps each match's capitals
- **Finding in the open document** — the command palette gets a `doc:` scope that finds matches in the open document, its comment threads included. Opening a search result in a document or a mail highlights the match and scrolls to it
- **Searching inside files** — Drive search looks inside documents, sheets, slides, boards, chats and plain-text files, not only at their names. A match on the name ranks above a match in the content
- **Keyboard shortcuts in Mail** — Gmail-style shortcuts move through, select, archive, delete and reply, with auto-advance to the next message. `z` undoes the last action and `Mod+Enter` sends. Press `?` for the full list, and turn shortcuts or auto-advance off in settings
- **Flagged mail** — flagged messages show a star in the list
- **Comment assignment** — assign a comment card to a person in Docs, Slides, Sheets and Stickies (in Sheets from the cell's comment menu). The assignee is notified and shown on the card. Filter by assignee, color and status, or across a whole Stickies board
- **Activity in editors** — the Recent Activity timeline from Drive opens in Docs, Sheets, Slides and Stickies from an Activity button next to sharing. It updates live, and every row links to what it describes
- **Starting a chat** — a two-step dialog: pick people or a whole team, then name the chat and choose where it lives. Open it from the chat sidebar, Drive's + New menu, or Start chat on a contact or team member
- **No duplicate chats** — if a chat with exactly those members exists, it opens instead, and "Create new chat" still makes a new one. Team chats go in a chats folder on the team drive
- **Chat share emails** — members with an account no longer get an email when added to a chat. Invitees without one still do
- **Drive views** — switch between a list and a grid of thumbnails, and sort by name, modified or size. Drive remembers your choice. Grid tiles work by keyboard, drag onto folders and show unread badges. Trash gets the same views, sorting and multi-select
- **Team drives everywhere** — the per-type views (Documents, Sheets, and so on), search, the Watched view and the chat sidebar include your team drives next to your personal drive
- **Live cursors in Sheets** — everyone editing a shared sheet sees the others' selections in their color, with name labels as in Docs
- **Formula references in Sheets** — while editing a formula, `F4` cycles the reference under the cursor through absolute and relative forms
- **Pasting attachments in Mail** — paste files or images from the clipboard straight into the composer as attachments
- **Team avatars** — upload an image for a team on its Admin page and it shows wherever the team appears. Profile, contact and team pictures use the same avatar editor
- **Demo mode** — a server can run as a public demo that resets itself. Visitors press "Enter demo" and land in a sample festival workspace as one of its members, with a warning banner and outgoing mail off. It runs at demo.eigen.is
- **Landing page** — admins can add their own link buttons (a title and a URL) to the landing page from Server Settings
- **Changelog page** — the marketing site gets a `/changelog` page generated from this file, linked from the site footer and the app's About dialog
- **Chat commands** — new `/whoami` and `/hide` slash commands

### Changed

- **Dark mode** — a monochrome dark theme. Cards, popovers and dialogs stand out from the background, and scrollbars follow the theme. The spreadsheet grid stays white. The app-colored topbar option is gone
- **Large mailboxes** — the message list loads in pages, and moving, reading, flagging and deleting apply at once. Syncing no longer blocks the list, and search runs on the server. Unread rows show a dot instead of a border
- **Notifications** — each notification says who did what to what, like a Recent Activity row, and a chat notification previews the message. Every row links to the exact card, comment or email, in the same tab
- **Names and profile cards** — every place that shows a user shows their display name, with a card on hover: chat authors, @-mentions and their suggestions, "Created by" lines and activity rows
- **Recalculation in Sheets** — editing recalculates only the cells that depend on the change instead of the whole workbook, so large sheets stay responsive while typing
- **Uploads** — an upload streams straight to disk, so a large one no longer takes its full size in server memory
- **Empty folders in Drive** — empty folders and views explain what belongs there and how to add it
- **Opening files again** — a file you already viewed isn't downloaded again unless it changed

### Fixed

- **Inserted images** — an image you insert in Docs, Slides or Sheets no longer vanishes right after it uploads
- **Imported spreadsheets** — imports that were never opened compute their formulas on the server, so previews and exports show values instead of blanks. Imported `m` and `M` date formats read as months or minutes correctly
- **Sums and fill in Sheets** — the selection's sum and count read each cell's real value, so formatted cells add up correctly. Drag-fill keeps the number format in every direction
- **Comparing and sorting in Sheets** — `=` and `<>` ignore case, as in Google Sheets, and sorting follows English alphabetical order. Highlights stop correctly at frozen rows and columns, and collaborators' cursors stay after you switch sheets
- **Moving mail** — a moved or deleted message shows up in its new mailbox without a reload, and a message you just moved no longer drops out of the list during a sync
- **Mail list** — the list scrolls back to the top when you change mailbox or search, and search gets a clear button. An inbox opened from a notification no longer gets stuck empty
- **Daylight saving time** — events no longer disappear from the 25-hour day when daylight saving time ends, and a local time that occurs twice resolves as the calendar standard says
- **Invitation links** — the calendar link in invitation emails opens the right month instead of the year 57479
- **Calendar apps (CalDAV)** — an occurrence you deleted can't come back through an edit in a calendar app. Older stored events load instead of failing, and edge cases in edited occurrences (time zones, floating times) are fixed for apps like Thunderbird
- **Chat** — a very tall new message scrolls into view. With no personal chats, the first team chat opens
- **Drive** — a `.txt` preview shows readable paragraphs, as `.md` does. A file name with accents no longer appears twice. Files on a team drive open from the per-type views and sidebar links
- **Contacts** — the contact and team-member detail views behave the same, and Edit/Delete are hidden when they don't apply instead of shown disabled
- **Deleting users** — deleting a user removes everything tied to the account, whichever way you delete it. Some ways left team memberships behind
- **Self-hosting** — the bundled Caddy makes browsers check for a new version on every load and reloads its config after an update, so a new version shows at once instead of a stale page
- **S3 storage** — an upload to S3-compatible storage that timed out halfway is found and repaired, and a damaged copy waiting to upload is refused
- **Storage reliability** — two files created with the same name at the same moment can no longer both exist, and opening and closing databases under load no longer races

### Security

- **Admin** — a signed-in user could create their own organization and pass the server's admin check. Admin rights belong to the server's organization only, and users can't create organizations
- **Sign-in from mail, calendar and file apps** — an account with 2FA can't be reached over IMAP, CalDAV or WebDAV with only its email and password: use an app password. Sign-ins over these protocols are rate-limited, except with a valid app password
- **Exports** — HTML exports of slides and sheets can't run scripts hidden in a document's styling, and PDF export can no longer be steered into fetching internal URLs
- **Calendar** — an update or delete checks that the event belongs to its calendar. Incoming invitation mail must match its sender, ignores replayed cancellations and applies replies to the right occurrence. A repeating event expands only so far
- **Server** — internal API endpoints can't be reached through the reverse proxy, and a client can't fake its address to dodge rate limits. API documentation and timing headers are off in production, and WebSocket messages have a size limit
- **Spreadsheet imports** — a crafted `.xlsx` file with forged headers or oversized contents is refused, with hard limits on unpacked size and cell count
- **Mail** — reading incoming mail is hardened against hostile input, with limits on parts and extracted text
- **Chat** — deleting a chat attachment can only touch that chat's own files

## [0.0.6] - 2026-06-25

Activity and history release. Every file gets a timeline, and you can watch files and folders. Copy, move and duplicate work across drives, comment cards take attachments, and spreadsheet imports keep much more. Also a filled-out help center, a visual refresh, and data-loss hardening for remote storage.

### Added

- **File activity and history** — every file in Drive keeps a timeline of what happened to it and who did it, from creation and upload to edits, renames, moves, copies and comments, in a Recent Activity panel in its details. Shared edits and comments are credited to whoever made them
- **File and folder watching** — watch a file or folder to be notified when it changes. Watching a folder covers everything inside it. A new Watched view lists everything you watch, and a burst of changes becomes one notification
- **Copy, move and duplicate** — right-click a file, folder or selection in Drive for Move to…, Copy to… or Duplicate. Copy also works across storage locations and into team drives, Move only within a drive. A folder copies with its contents, and a copied document stands alone
- **Comment attachments** — attach files to comment cards in Docs, Slides, Sheets and Stickies, and to chat. Paste or drop files into the card form or the chat input
- **Excel import and export** — an XLSX import keeps hyperlinks, data-validation rules, conditional formatting, filters, hidden rows and columns, and frozen panes. They survive an XLSX export too
- **Formatting in Sheets** — a formatting toolbar with font, size, bold and italic. The Format → Number menu matches Google Sheets, with custom format dialogs for dates, numbers and currency
- **Filters in Sheets** — the column filter menu can filter by condition (text contains, greater than, and so on), not only by picking values
- **Resolving cards** — resolve a Stickies card, and reopen it later. Resolved cards show a check
- **Context menu in Slides** — right-click a slide object for a context menu of its actions
- **Help center** — Eigen Support has 120 articles. Search them on the site, or from the command palette with the new Help scope
- **Playback and downloads in Drive** — video and audio scrub instantly in the preview, and an interrupted download can resume
- **Licenses page** — a new `/licenses` page on the marketing site lists the open-source software Eigen is built on

### Changed

- **App switcher** — a new app switcher: a grid of large app-colored icons with names
- **Visual refresh** — lighter fonts, Drive file icons tinted by app, an animated `eigen|app⟩` wordmark on the landing page and Space home, and a topbar that can be app-colored or neutral. Drive, Trash and Calendar layouts are tidier
- **Landing page** — the landing page is prerendered, so it shows instantly and search engines read it better. Signed-in visitors go straight into the app
- **Inserting rows in Sheets** — inserting or deleting rows and columns no longer sends the whole sheet, so large sheets stay responsive

### Fixed

- **Deleting from Trash in Mail** — deleting an email in Trash from the message toolbar asks for confirmation and deletes it for good, instead of doing nothing
- **Reading mail** — an HTML email made for a light background stays on a light background in dark mode. Unread senders are bolder. A mailbox that fails to load says so instead of showing "no emails"
- **Drive** — the preview's next/previous arrows work again for files opened from the Shared and file-type views
- **Slides on medium screens** — the editing controls (undo/redo and add slide/text/image) stay reachable through an Edit menu instead of disappearing
- **Sheets** — imported dates render through their number format, an unknown filter condition matches every row instead of hiding them all, and cell focus returns when a context menu closes
- **Accessibility** — buttons with only an icon have names for screen readers and work by keyboard. Tall popovers and menus fit the window and scroll instead of being cut off
- **S3 storage** — uploads to S3-compatible storage finish in the background, so slow or failing storage means a retry later instead of a hung or failed request, without losing data
- **Stored documents** — data recovered after a crash syncs again, and a stored document is never overwritten with an empty or broken copy

### Security

- **Team storage** — a team's list of storage locations is no longer readable by non-members
- **Uploaded HTML and SVG** — Drive shows uploaded files in a way that stops an HTML or SVG file from running scripts
- **Sign-in** — a guest's one-time code can't be used twice to create two sessions. Sign-in and 2FA allow 10 tries per minute per IP
- **Rate limits** — rate limits count per real client IP behind the reverse proxy (avatars don't count), which fixes a lockout of the whole server
- **Calendar** — canceled events don't count as busy, and a replayed invitation email with an old sequence number is ignored
- **Links in cells** — a link in a cell opens only for allowed link types, in a tab that can't reach back into Eigen, and a crafted link can't stall the parser

## [0.0.5] - 2026-06-04

Version history release. Automatic versions you can restore in every collaborative app and in chat, new slide tools (rotate, Alt-drag to duplicate, align and distribute), a fresh look for spreadsheets, and faster storage, previews and boards.

### Added

- **Version history** — Docs, Sheets, Slides, Stickies and Chat keep versions automatically. File → Version history lets you browse and restore one, and everyone with the document open sees the restore at once. Eigen keeps hourly, daily, weekly and monthly versions
- **Rotating in Slides** — rotate objects with a rotate handle that shows the angle as you turn. Hold Shift to snap to common angles. Resizing follows the rotation
- **Duplicating in Slides** — hold Alt and drag an object to drop a duplicate
- **Align and distribute in Slides** — an Arrange section in the properties sidebar aligns and distributes the selected objects
- **S3 versioning warning** — when a configured S3 bucket has object versioning off or suspended, the storage settings (setup wizard, server settings, a team's storage locations) warn you and recommend versioning with a lifecycle rule for old versions

### Changed

- **Folder sizes** — folders and documents in Drive show their real size instead of 0
- **New look in Sheets** — a new look for the formula bar, headers, grid surroundings and bottom bar, in theme colors. One compact bar holds the sheet tabs and the selection's Count, Sum and Average, and the all-sheets list shows each sheet's color
- **Editor look** — Slides, Stickies and Sheets look like Docs, with rounded canvas corners and the same toolbar height
- **Large boards** — large Stickies boards stay smooth: editing one card no longer redraws the whole board
- **Previews** — document, sheet and slide previews show the last saved preview at once and refresh in the background, instead of making you wait the first time you look after an edit
- **Storage** — collaborative documents are compressed on disk, so they grow more slowly

### Fixed

- **Cross-sheet formulas** — a formula that reads a cell on another sheet refreshes, even when that row hasn't loaded yet
- **Attendee addresses** — attendee email addresses are validated when added to an event
- **Storage reliability** — documents and chats are hardened against data loss: files are created in one step, and a failed sync no longer goes unnoticed

## [0.0.4] - 2026-05-28

Search release. A Mod+K command palette that searches Drive and mail, native scrolling in spreadsheets, much faster opening of large spreadsheets, compact file previews, and rich text on sticky cards.

### Added

- **Command palette** — press `Mod+K` or the topbar search pill to search files, mail and contacts, switch apps, create documents and act on the current selection. Type an email address, a URL or a contact's name and it offers "Send mail to…" in one press
- **Searching files and mail** — search the text of Drive files and mail, one kind at a time with `file:`, `mail:` or the scope chip that Tab switches. Mail search filters by mailbox, `from:` and `to:`, and leaves out trash and spam unless you ask
- **Task lists on cards** — Stickies card descriptions are rich text with task lists. Ticking a box on the board or in the card dialog is saved, and cards show how many tasks are done
- **Help center** — a searchable Eigen Support help center on the website, with a guide to mounting your drive over WebDAV
- **Mail a file** — "Mail to…" in Drive's item context menu opens a mail composer with the file attached

### Changed

- **Scrolling in Sheets** — scrolling is native: wheel, trackpad, keyboard, touch and the browser's scrollbar all work directly, and the grid no longer bounces and tears at its edges
- **Opening large sheets** — a large imported spreadsheet opens much faster: a 16-sheet xlsx that took about 60 seconds shows in a couple of seconds. Big sheets also open much faster over a slow connection
- **Previews** — quick look shows part of a large file (the first sheet, the first 8 slides, the first 20 blocks of a document) with a note to open it for the rest. Downloads and exports stay complete, and old preview files are cleaned up

### Fixed

- **Sheets (XLSX import)** — a file with formatted link cells, such as a Google Sheets export, no longer fails with "not a valid xlsx file"
- **Formulas in Sheets** — a formula that is only a reference to an empty cell, such as `='Sheet'!B13`, gives `0` instead of `true`
- **Month and weekday names** — month and weekday names are in English, like the rest of Eigen, instead of in the browser's language
- **2FA setup** — the 2FA setup QR code in Space renders again instead of crashing the setup step
- **Setup** — you can run the first-run wizard again after a partial failure, instead of getting stuck on "user already exists"
- **Admin** — team and member action errors show the real message instead of `[object Object]`
- **Sidebar** — long chat and folder names truncate with an ellipsis instead of forcing a horizontal scrollbar

## [0.0.3] - 2026-05-18

Quality release. Video thumbnails, images that show the moment you insert them, one kind of comment card everywhere, a new Drive properties panel, one sidebar across Drive and the document apps, and a cleanup of the spreadsheet engine.

### Added

- **Video thumbnails** — an uploaded video gets a thumbnail from one second in, and its details show its length. ffmpeg ships in the Docker image. Without it, a video gets no thumbnail and no error
- **Inserting images** — in Docs, Slides and Sheets, a dropped or pasted image shows at once, while it uploads. An upload left behind by a crashed tab is cleaned up
- **Box selection in Slides** — box selection by direction, as in design tools: drag right to select what's fully inside, drag left to select what the box touches
- **Resizing in Slides** — hold Alt to resize objects from their center, and Shift to keep their proportions
- **Slide backgrounds** — solid colors and gradients for slide and text box backgrounds, in one panel. It starts with the brand color and keeps your color when you switch between solid and gradient
- **Gradients in PDF** — slide PDF downloads include gradient backgrounds
- **Comment cards** — Docs, Slides, Sheets and Stickies use the same comment card, with its author, date and color. The paperclip button attaches a file from Drive
- **Drive properties panel** — a new properties panel with tabs, and the same item menu in the list and in the preview
- **Sidebar** — Drive and the document apps share one sidebar, with each app's accent color, uppercase section labels, and links to the other apps
- **Toolbars** — Slides and Stickies get the shared sharing badge and undo and redo buttons
- **Stickies cards** — a new card scrolls into view, and board cards have a minimum height
- **Admin lists** — letter dividers in the members, guests and orphans lists

### Changed

- **Comments in Sheets** — the comments sidebar sits next to the grid instead of on top of it
- **App links** — app links come from a separate `EIGEN_STATIC_BIND` setting while the server runs, which fixes installs where the API and the apps share one address
- **Drive previews** — document and slide thumbnails scale to their real width, and thumbnails of text and code files show an A4 page
- **Mail settings** — mail settings get their own section in the App settings sidebar
- **Performance** — images load without blocking the page, so every app scrolls and draws more smoothly
- **Snapping in Slides** — dragging with snapping does less work, so it stays smooth

### Fixed

- **Drive** — a new image no longer flashes as broken when its upload finishes, a missing document says it's not found instead of failing silently, and internal fields no longer show in a file's details
- **Mail addresses** — a broken address inside angle brackets, such as `<foo@>`, is refused
- **Comments** — the card dialog no longer opens by itself after you add a comment in Docs, Slides and Sheets, and other people see a new comment without a reload
- **Comment threads** — a thread is half the window tall again, and "View comment" always has the same icon. In Docs, opening a comment's link again works, and a comment card shows correctly before the document has synced
- **Slide backgrounds** — a background fill no longer counts as changed when it isn't, and the "Apply to" list and the "Apply" button have the same height
- **Members list** — Shift+Arrow extends selection in the Admin members list
- **Chat** — a failed edit or delete shows an error
- **Sheets** — closing a sheet on the server can no longer close it twice

## [0.0.2] - 2026-05-11

Maintenance release. Email notifications, guest access settings, XLSX import, security hardening, and many spreadsheet fixes.

### Added

- **Excel import** — open an `.xlsx` file in Drive to convert it into an Eigen sheet, with its values, number formats, formulas, merged cells, borders, fonts, and column and row sizes
- **Links in mail** — plain `http://` and `https://` addresses in received mail become links
- **Admin → Email notifications** — four switches for outgoing mail: calendar invitations to guests, mail when someone gets access to a file, file access requests, and mail to a shared file's collaborators
- **Admin → Guest access** — a switch for open signup and the number of inactive days before a guest is removed (by default open signup is on, and guests go after 7 inactive days)
- **Emailing collaborators** — email the collaborators on a shared file in Drive, from a composer that starts with your email signature
- **Drive emails** — mail goes out for access requests, new access and shares, if the Admin switches allow it
- **Calendar invitations** — guests with an Eigen account get an invitation by email, if the calendar invitation switch is on
- **Avatars** — a user or team avatar shows who it is in a popover

### Changed

- **Spreadsheet edits** — a value you just typed survives a reload before the next automatic save, and is in an XLSX export too
- **Email layout** — share, access request, attachment and collaborator emails share one layout, and file chips look the same in mail, chat and Drive
- **Mail notifications** — a new mail no longer notifies twice
- **Popovers** — no longer cut off at the edge of the window

### Fixed

- **Spreadsheet paste** — pasting diagonal borders over a copy of several ranges no longer crashes
- **Spreadsheet rows and columns** — an insert or delete on a read-only range, or a broken one, shows a clear error instead of damaging the sheet
- **Dialogs** — a click that starts inside a dialog and ends outside no longer closes it, for example when you select text past its edge
- **Composers** — chat, mail and Drive composers drop empty lines at the end before they save
- **Welcome and invite emails** — headers with non-English characters show correctly
- **Shared-document emails** — the plain-text version includes the document's link
- **Postfix** — DKIM-signs mail relayed from the Docker bridge network, and delivers to Eigen one recipient at a time
- **Guest cleanup** — waits until setup is done, and repairs a guest's account at every sign-in. Two code requests at once no longer clash
- **About dialog** — shows the build date in a readable format

### Security

- **Mail templates** — text a user typed is escaped in welcome and invite emails
- **Guest sign-in codes** — at most 3 requests per email and 10 per IP an hour
- **Mail body links** — open in a new tab that can't reach back into Eigen or see the page you came from

## [0.0.1] - 2026-05-03

First public release. A workspace you host yourself, with email, file storage, documents, spreadsheets, presentations, kanban boards, calendar, contacts and real-time chat. They all share one API, one sign-in and one UI.

### Apps

- **Mail** — webmail with full mailbox management. Mail is stored as Maildir++ on disk, with IMAP through Dovecot
- **Drive** — files and folders with sharing, permissions, thumbnails and previews, stored on local disk (as named files or flat keys) or on S3
- **Docs** — collaborative document editor, with export to DOCX, PDF and HTML
- **Sheets** — collaborative spreadsheets
- **Slides** — collaborative presentations on a 1920×1080 pixel canvas with presentation mode
- **Stickies** — collaborative kanban boards with a chat thread on every card
- **Calendar** — repeating events, invitations with RSVP, shared and team calendars
- **Contacts** — contact management with avatars
- **Chat** — real-time chat with over 100 slash commands, most of them emotes. A chat lives in Drive and is shared like a file, and docs and kanban cards use chats as comment threads
- **Space** — personal account settings, profile, and preferences
- **Admin** — manage the organization, teams, members, roles, quotas and server settings, with a setup wizard for the first run

### Protocols

- **IMAP** — through Dovecot, on the same mail on disk as the web app
- **CalDAV** — a server with discovery, sync and repeating events, tested with Thunderbird
- **WebDAV** — mount Drive as a network drive (RFC 4918 Class 1 and 2)
- **SMTP** — submission on ports 587 and 465 with DKIM signing. Postfix handles inbound and outbound mail

### Auth

- **Sign-in** — email and password, with optional TOTP 2FA
- **App passwords** — for IMAP, CalDAV and WebDAV access
- **Organizations** — teams and role-based admin
- **Guests** — guest access to shared items

### Deployment

- **Docker Compose** — a stack with optional `edge` (Caddy) and `mail` (Postfix, Dovecot, Unbound) profiles. Leave either out when the host already runs its own web server or mail server
- **`bun run setup`** — an interactive setup of four questions that writes `.env.production`
- **HTTPS and DKIM** — automatic HTTPS via Caddy, and automatic DKIM key generation
- **Backups and updates** — a backup script, and an update script that migrates automatically
- **Mail domain** — mail addresses can use another domain (`MAIL_DOMAIN`) than the web address (`DOMAIN`)
