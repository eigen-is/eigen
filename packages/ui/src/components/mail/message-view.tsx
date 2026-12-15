// One mail message, drawn the same way wherever its fields came from, such as the mail reader's stored message or the
// `.eml` quick look's served payload: the subject, the sender line with a popover of every address, the chips the host
// passes in and the body, whose remote images wait until the viewer loads them. A sender the server named as a member
// shows as that member; any other shows as usePerson shows an address, with the name the header gives.

import { formatDateTime } from '@workspace/lib/date';
import { flattenAddresses, NO_SUBJECT, stripRemoteContent } from '@workspace/lib/mail';
import { usePerson } from '@workspace/lib/public';
import type { AddressObject } from '@workspace/lib/types/mail';
import type { Reference } from '@workspace/lib/types/owner';
import { emailReference } from '@workspace/lib/types/owner';
import { truncateText } from '@workspace/lib/validation';
import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { useMemo } from 'react';
import { Button } from '../button';
import { Popover, PopoverContent, PopoverTrigger } from '../popover';
import { Separator } from '../separator';
import { ShadowContent } from '../shadow-content';
import { MailComposeLink } from '../user/mail-compose-link';
import { UserAvatar } from '../user/user-avatar';

// A browser lays out a longer text too slowly. The stored message keeps all of it.
const SHOWN_TEXT_MAX_LENGTH = 2 * 1024 * 1024;

// A repeated header parses to a list, a single one to an object.
type AddressField = AddressObject | AddressObject[] | null | undefined;

type MessageViewProps = {
    // The account that holds the message, which its addresses write from. A file in Drive is in none.
    ownerId?: string;
    subject?: string | undefined;
    from?: AddressField;
    // The member the server says sent it.
    senderRef?: Reference;
    replyTo?: AddressField;
    to?: AddressField;
    cc?: AddressField;
    bcc?: AddressField;
    date?: Date | null | undefined;
    html?: string | null | undefined;
    // Shown when there is no HTML.
    text?: string | null | undefined;
    // The message has HTML that can't be shown, which a line says above its text.
    htmlOmitted?: boolean;
    onDownloadOriginal?: () => void;
    // A message the viewer sent reads as its recipients: the primary line names who it went to.
    isSent?: boolean;
    // A ?q= landing term, highlighted in the rendered body.
    highlightTerm?: string;
    // The chips under the header: the reader's own, with their actions, or the preview's plain ones.
    attachments?: ReactNode;
    // What the host draws after the body, inside the message's own spacing, such as the reader's invite widgets.
    footer?: ReactNode;
    // The body is drawn without its remote content until the viewer loads it. A served preview comes stripped
    // from the server, so nothing is held back and no line shows.
    remoteImagesLoaded?: boolean;
    onLoadRemoteImages?: () => void;
};

export function MessageView({
    ownerId,
    subject,
    from,
    senderRef,
    replyTo,
    to,
    cc,
    bcc,
    date,
    html,
    text,
    htmlOmitted,
    onDownloadOriginal,
    isSent,
    highlightTerm,
    attachments,
    footer,
    remoteImagesLoaded,
    onLoadRemoteImages,
}: MessageViewProps) {
    const formattedDate = date ? formatDateTime(date) : 'Unknown date';
    const stripped = useMemo(
        () => (html && !remoteImagesLoaded ? stripRemoteContent(html) : null),
        [html, remoteImagesLoaded],
    );
    const shownHtml = stripped ? stripped.html : html;
    const header: HeaderFields = { ownerId, subject, from, replyTo, to, cc, bcc, formattedDate };

    return (
        <div className="space-y-4 mb-6">
            <div>
                <h1 className="eigen-title mb-4">{subject || NO_SUBJECT}</h1>

                <MailHeader header={header} senderRef={isSent ? undefined : senderRef} isSent={isSent} />
            </div>

            <Separator />

            {attachments}

            {stripped?.blocked && (
                <BodyNotice text="Remote images are hidden." action="Load images" onAction={onLoadRemoteImages} />
            )}
            {htmlOmitted && (
                <BodyNotice
                    text="This message is shown without its formatting."
                    action="Download original"
                    onAction={onDownloadOriginal}
                />
            )}

            <div className="prose prose-sm max-w-4xl">
                <ShadowContent
                    content={shownHtml || truncateText(text ?? '', SHOWN_TEXT_MAX_LENGTH)}
                    contentType={shownHtml ? 'html' : 'text'}
                    className="w-full"
                    highlightTerm={highlightTerm}
                />
            </div>

            {footer}
        </div>
    );
}

// A muted line above the body on what it leaves out, with the way to the rest where the host has one.
function BodyNotice({ text, action, onAction }: { text: string; action: string; onAction?: () => void }) {
    return (
        <p className="text-xs text-muted-foreground">
            {text}
            {onAction && (
                <>
                    {' '}
                    <Button
                        type="button"
                        variant="link"
                        size="xs"
                        className="h-auto px-0 text-foreground"
                        onClick={onAction}
                    >
                        {action}
                    </Button>
                </>
            )}
        </p>
    );
}

function addressObjects(field: AddressField): AddressObject[] {
    return Array.isArray(field) ? field : field ? [field] : [];
}

// The addresses of a header field, with the members of an RFC 2822 group in place of the group.
function collectAddresses(field: AddressField): { name: string; address: string }[] {
    return addressObjects(field).flatMap((obj) => flattenAddresses(obj.value));
}

function AddressList({ field, ownerId }: { field: AddressField; ownerId: string | undefined }) {
    const addresses = collectAddresses(field);
    return addresses.map(({ name, address }, idx) => (
        <span key={address}>
            <span className="text-xs text-muted-foreground">
                <MailComposeLink email={address} label={name ? `${name} <${address}>` : address} ownerId={ownerId} />
            </span>
            {idx < addresses.length - 1 ? ', ' : ''}
        </span>
    ));
}

type HeaderFields = Pick<MessageViewProps, 'ownerId' | 'subject' | 'from' | 'replyTo' | 'to' | 'cc' | 'bcc'> & {
    formattedDate: string;
};

function MailHeaderDetails({ header }: { header: HeaderFields }) {
    const addressRows = [
        { label: 'From', field: header.from },
        { label: 'Reply-to', field: header.replyTo },
        { label: 'To', field: header.to },
        { label: 'Cc', field: header.cc },
        { label: 'Bcc', field: header.bcc },
    ];
    const rows: { label: string; node: ReactNode }[] = addressRows
        .filter(({ field }) => field)
        .map(({ label, field }) => ({ label, node: <AddressList field={field} ownerId={header.ownerId} /> }));
    rows.push({ label: 'Date', node: <span className="text-foreground">{header.formattedDate}</span> });
    if (header.subject)
        rows.push({ label: 'Subject', node: <span className="text-foreground">{header.subject}</span> });

    return (
        <div className="text-sm">
            {rows.map((r) => (
                <div key={r.label} className="grid grid-cols-[80px_1fr] gap-2 py-1">
                    <span className="text-muted-foreground">{r.label}:</span>
                    <span className="break-words">{r.node}</span>
                </div>
            ))}
        </div>
    );
}

function MailHeader({
    header,
    senderRef,
    isSent,
}: {
    header: HeaderFields;
    senderRef: Reference | undefined;
    isSent?: boolean;
}) {
    const toAndCc = [...collectAddresses(header.to), ...collectAddresses(header.cc)];
    // A message sent only to Bcc has no To line, and this line is the way to its details.
    const summaryLabel = toAndCc.length ? 'To' : 'Bcc';
    const recipients = toAndCc.length ? toAndCc : collectAddresses(header.bcc);
    const primary = isSent ? recipients[0] : addressObjects(header.from)[0]?.value[0];
    const primaryEmail = primary?.address || '';
    const primaryRef = senderRef ?? emailReference(primaryEmail);
    const primaryName = usePerson(primaryRef, { name: primary?.name }).displayName || primaryEmail || 'Unknown';

    const summaryNames = recipients.map((a) => a.name || a.address);

    return (
        <div className="flex items-center">
            <UserAvatar reference={primaryRef} name={primary?.name} />
            <div className="ml-3 flex-1 min-w-0">
                <div className="flex items-baseline gap-2 min-w-0">
                    <span className="text-sm font-medium text-foreground truncate">{primaryName}</span>
                    {primaryEmail && primaryEmail !== primaryName && (
                        <span className="text-xs text-muted-foreground truncate">&lt;{primaryEmail}&gt;</span>
                    )}
                </div>
                <div className="flex justify-between items-center gap-1 text-xs text-muted-foreground whitespace-nowrap">
                    {summaryNames.length > 0 ? (
                        <Popover>
                            <PopoverTrigger asChild>
                                <button
                                    type="button"
                                    className="flex items-center gap-1 min-w-0 hover:text-foreground rounded cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                    <span className="truncate">
                                        {summaryLabel}: {summaryNames.join(', ')}
                                    </span>
                                    <ChevronDown className="h-3 w-3 shrink-0" />
                                </button>
                            </PopoverTrigger>
                            <PopoverContent
                                align="start"
                                collisionPadding={8}
                                className="w-[28rem] max-w-[calc(100vw-2rem)]"
                            >
                                <MailHeaderDetails header={header} />
                            </PopoverContent>
                        </Popover>
                    ) : (
                        <span />
                    )}
                    <span className="ml-auto shrink-0">{header.formattedDate}</span>
                </div>
            </div>
        </div>
    );
}
