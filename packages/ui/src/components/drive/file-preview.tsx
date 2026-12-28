// Quick look: one file of a list, such as a Drive item or a mail attachment, in the quick preview lightbox, which
// pages through its siblings. It picks a body by the file's preview mode: an image, a video, a PDF, or a text preview
// the server rendered, such as a doc drawn on its paper. Its footer holds Open and the file's actions, which come from
// the shared file action registry.

import { getDriveItemUrl, getDrivePreviewUrl } from '@workspace/lib/api';
import { DEFAULT_PAGE_SETUP, DOC_PROSE_CLASS, normalStyleProperties, pageBoxStyle } from '@workspace/lib/docs/eigendoc';
import { useTextPreview } from '@workspace/lib/drive';
import { getPreviewMode, subjectInfo } from '@workspace/lib/file-subject';
import { useMailTextPreview } from '@workspace/lib/mail';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { FileSubject, MailPartRef } from '@workspace/lib/types/file-subject';
import type { TextPreviewResult } from '@workspace/lib/types/preview';
import { cn, IMAGE_CHECKERBOARD_STYLE } from '@workspace/ui/lib/utils';
import { ArrowRight, FolderDown } from 'lucide-react';
import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { useFileActionRunner } from '../file-actions/use-file-action-runner';
import { EmptyState } from '../layout/app/empty-state';
import { LoadErrorState } from '../layout/app/error-state';
import { LoadingState } from '../layout/app/loading-state';
import { PREVIEW_BODY_MAX_HEIGHT, PreviewLightbox, previewFitStyle } from '../preview-lightbox';
import { EmlPreviewContent, MailEmlPreviewContent } from './eml-preview-content';
import { getFileIcon } from './file-presentation';
import { IcsPreviewContent, MailIcsPreviewContent } from './ics-preview-content';
import { PREVIEW_PANE_CLASS } from './preview-pane';
import { MailVCardPreviewContent, VCardPreviewContent } from './vcard-preview-content';

type FilePreviewProps = {
    subject: FileSubject;
    siblings: FileSubject[];
    onClose: () => void;
    onPrev: () => void;
    onNext: () => void;
};

export function FilePreview({ subject, siblings, onClose, onPrev, onNext }: FilePreviewProps) {
    // The overlay is Quick Look itself, so the registry's own row is the one it drops.
    const runner = useFileActionRunner(subject, siblings, ['quick-look']);
    const { drive } = subject;
    const info = subjectInfo(subject);
    const previewMode = getPreviewMode(subject);
    // The transcode route is a Drive item's alone; anything else previews the bytes it embeds.
    const previewUrl = drive ? drivePreviewUrl(drive) : info.embedUrl;
    const aspectRatio =
        drive?.details?.width && drive.details.height ? drive.details.width / drive.details.height : undefined;
    const index = siblings.findIndex((sibling) => subjectInfo(sibling).key === info.key);
    const hasPrev = index > 0;
    const hasNext = index >= 0 && index < siblings.length - 1;
    // Only Drive's pictures load ahead: they are resized, and a mail part is its original file, often megabytes.
    const neighbors = [siblings[index - 1], siblings[index + 1]].flatMap((sibling) =>
        sibling?.drive && getPreviewMode(sibling) === 'image'
            ? [{ thumbnailUrl: subjectInfo(sibling).thumbnailUrl, previewUrl: drivePreviewUrl(sibling.drive) }]
            : [],
    );

    const openUrl = drive ? getDriveItemUrl(drive) : undefined;
    const downloadableSiblings = siblings.filter((sibling) => !!subjectInfo(sibling).downloadUrl);

    return (
        <PreviewLightbox
            title={info.name}
            hasPrev={hasPrev}
            hasNext={hasNext}
            onPrev={onPrev}
            onNext={onNext}
            onClose={onClose}
            footer={
                <>
                    {openUrl && (
                        <FooterButton href={openUrl}>
                            <ArrowRight className="size-3.5" />
                            Open
                        </FooterButton>
                    )}
                    {runner.actions.map((action) => (
                        <FooterActionButton
                            key={action.id}
                            onClick={() => runner.run(action)}
                            disabled={runner.isPending}
                        >
                            <action.icon className="size-3.5" />
                            {action.label}
                        </FooterActionButton>
                    ))}
                    {subject.attachment && downloadableSiblings.length >= 2 && (
                        <FooterActionButton
                            onClick={() => runner.openPicker(downloadableSiblings)}
                            disabled={runner.isPending}
                        >
                            <FolderDown className="size-3.5" />
                            Save all ({downloadableSiblings.length})
                        </FooterActionButton>
                    )}
                    {runner.dialogs}
                </>
            }
        >
            {/* Keyed so a file never inherits the previous one's scroll position, loaded flag or measured ratio. */}
            <Fragment key={info.embedUrl}>
                {previewMode === 'image' && (
                    <ProgressiveImage
                        thumbnailUrl={info.thumbnailUrl}
                        previewUrl={previewUrl}
                        neighbors={neighbors}
                        alt={info.name}
                        aspectRatio={aspectRatio}
                    />
                )}
                {previewMode === 'video' && (
                    <PreviewVideo src={info.embedUrl} poster={info.thumbnailUrl} aspectRatio={aspectRatio} />
                )}
                {previewMode === 'audio' && (
                    <div className="bg-background rounded-lg p-8 flex flex-col items-center gap-4">
                        <span className="text-sm text-muted-foreground">{info.name}</span>
                        <audio src={info.embedUrl} controls autoPlay className="w-80" />
                    </div>
                )}
                {previewMode === 'pdf' && (
                    <iframe src={info.embedUrl} className={cn(PREVIEW_PANE_CLASS, 'rounded bg-background')} />
                )}
                {/* A Drive item and a mail part preview alike. Each loads through its own hook, so each has its own
                    component. */}
                {previewMode === 'text' && drive && <TextPreviewContent path={drive} />}
                {previewMode === 'text' && subject.mail && <MailTextPreviewContent part={subject.mail} />}
                {previewMode === 'vcard' && drive && <VCardPreviewContent path={drive} />}
                {previewMode === 'vcard' && subject.mail && (
                    <MailVCardPreviewContent part={subject.mail} size={info.size} />
                )}
                {previewMode === 'eml' && drive && <EmlPreviewContent path={drive} />}
                {previewMode === 'eml' && subject.mail && (
                    <MailEmlPreviewContent part={subject.mail} size={info.size} />
                )}
                {previewMode === 'ics' && drive && <IcsPreviewContent path={drive} />}
                {previewMode === 'ics' && subject.mail && (
                    <MailIcsPreviewContent part={subject.mail} size={info.size} />
                )}
                {previewMode === 'fallback' && (
                    <div className="flex flex-col items-center gap-4 text-white">
                        {getFileIcon(info.mimeType, drive?.type ?? 'file', info.name, {
                            className: 'size-16 text-muted-foreground',
                        })}
                        <span className="eigen-title">{info.name}</span>
                        <span className="text-sm text-muted-foreground">No preview available</span>
                    </div>
                )}
            </Fragment>
        </PreviewLightbox>
    );
}

function drivePreviewUrl(path: DrivePath): string {
    return getDrivePreviewUrl(path.ownerId, path.mountId, path.id, path.updatedAt);
}

function TextPreviewContent({ path }: { path: DrivePath }) {
    const { data, error } = useTextPreview(path.ownerId, path.mountId, path.id, path.updatedAt, true);
    return <TextPreviewBody data={data} error={error} />;
}

function MailTextPreviewContent({ part }: { part: MailPartRef }) {
    const { data, error } = useMailTextPreview(part.ownerId, part.messageId, part.index, true);
    return <TextPreviewBody data={data} error={error} />;
}

function TextPreviewBody({ data, error }: { data: TextPreviewResult | undefined; error: Error | null }) {
    return (
        <div className={cn(PREVIEW_PANE_CLASS, 'overflow-auto rounded bg-background')}>
            {!data ? (
                error ? (
                    <LoadErrorState what="the preview" error={error} />
                ) : (
                    <LoadingState />
                )
            ) : !data.body ? (
                <EmptyState message="No preview available" />
            ) : data.mode === 'eigendoc' ? (
                // eigen-paper draws the page light, as the editor does, and keeps the dark theme's rules off the prose.
                // `isolate` keeps a figure set behind the text on the paper, and `overflow-hidden` cuts one placed past
                // the paper's edge.
                <div
                    className="eigen-paper mx-auto bg-background isolate overflow-hidden"
                    style={{
                        ...pageBoxStyle(data.page ?? DEFAULT_PAGE_SETUP),
                        ...(data.style && normalStyleProperties(data.style)),
                    }}
                >
                    <div
                        className={cn('eigen-prose tiptap', DOC_PROSE_CLASS)}
                        dangerouslySetInnerHTML={{ __html: data.body }}
                    />
                </div>
            ) : data.mode === 'eigenslides' ? (
                <div className="p-8 bg-muted/50 min-h-full">
                    <div
                        className="w-full max-w-[960px] mx-auto flex flex-col gap-4 [&>.page-fit]:rounded [&>.page-fit]:shadow-md"
                        dangerouslySetInnerHTML={{ __html: data.body }}
                    />
                </div>
            ) : data.mode === 'eigensheets' ? (
                <div className="p-8 min-h-full">
                    <div className="eigensheets-preview mx-auto" dangerouslySetInnerHTML={{ __html: data.body }} />
                </div>
            ) : data.mode === 'eigenvector' ? (
                <div className="p-8 min-h-full flex justify-center">
                    <div className="w-full max-w-[960px]" dangerouslySetInnerHTML={{ __html: data.body }} />
                </div>
            ) : data.mode === 'eigenstickies' ? (
                <div
                    className="flex min-h-full w-max min-w-full flex-col bg-muted"
                    dangerouslySetInnerHTML={{ __html: data.body }}
                />
            ) : (
                <div
                    className="eigen-prose p-8 max-w-4xl mx-auto [&_pre]:whitespace-pre-wrap [&_pre]:break-words"
                    dangerouslySetInnerHTML={{ __html: data.body }}
                />
            )}
        </div>
    );
}

// Without a stored size, as for a mail part, the film fits the room once its metadata gives its shape.
function PreviewVideo({ src, poster, aspectRatio }: { src: string; poster?: string; aspectRatio?: number }) {
    const [loadedRatio, setLoadedRatio] = useState<number>();
    return (
        <video
            src={src}
            poster={poster}
            controls
            autoPlay
            className="rounded"
            style={previewFitStyle(aspectRatio ?? loadedRatio)}
            onLoadedMetadata={(e) => setLoadedRatio(e.currentTarget.videoWidth / e.currentTarget.videoHeight)}
        />
    );
}

// The thumbnail stands in until the picture has loaded. The thumbnails an arrow key would show next load at once, and
// their pictures after this one, so they never slow it down.
function ProgressiveImage({
    thumbnailUrl,
    previewUrl,
    neighbors,
    alt,
    aspectRatio,
}: {
    thumbnailUrl?: string;
    previewUrl: string;
    neighbors: readonly { thumbnailUrl?: string; previewUrl: string }[];
    alt: string;
    aspectRatio?: number;
}) {
    const previewRef = useRef<HTMLImageElement>(null);
    const [loadedRatio, setLoadedRatio] = useState<number>();
    const loaded = loadedRatio !== undefined;
    const showLoaded = (image: HTMLImageElement) => setLoadedRatio(image.naturalWidth / image.naturalHeight);

    // A picture the browser already holds shows in the first frame, as its load event comes a frame later.
    useLayoutEffect(() => {
        const image = previewRef.current;
        if (image?.complete && image.naturalWidth > 0) showLoaded(image);
    }, []);

    // Without known dimensions the box hugs the image once loaded, so clicks beside it still reach the backdrop.
    const ratio = aspectRatio ?? loadedRatio;
    // Once the ratio is known, the box is exactly the image area, so the checkerboard sits only behind the image.
    // That keeps transparent line art readable on the dark backdrop.
    const style: React.CSSProperties = ratio
        ? { ...previewFitStyle(ratio), ...IMAGE_CHECKERBOARD_STYLE }
        : { width: '90vw', height: PREVIEW_BODY_MAX_HEIGHT };

    return (
        <div className="relative rounded" style={style}>
            {/* The thumbnail leaves as the picture shows, as its upscaled edges would show through the transparent
                parts of an SVG or PNG. Loaded is not decoded, and Firefox would draw the empty box meanwhile, so both
                decode before they are drawn. */}
            {thumbnailUrl && !loaded && (
                <img
                    src={thumbnailUrl}
                    alt={alt}
                    decoding="sync"
                    className="absolute inset-0 w-full h-full rounded object-contain"
                />
            )}
            {/* Invisible until it has loaded, so one that fails leaves the thumbnail and no broken-image icon. */}
            <img
                ref={previewRef}
                src={previewUrl}
                alt={alt}
                decoding="sync"
                className={cn('absolute inset-0 w-full h-full rounded object-contain', !loaded && 'opacity-0')}
                onLoad={(e) => showLoaded(e.currentTarget)}
            />
            {neighbors.map((neighbor) => (
                <Fragment key={neighbor.previewUrl}>
                    {neighbor.thumbnailUrl && <img src={neighbor.thumbnailUrl} alt="" hidden />}
                    {loaded && <img src={neighbor.previewUrl} alt="" hidden />}
                </Fragment>
            ))}
        </div>
    );
}

// An anchor rather than a button, so a Cmd-click or a middle click opens the file in a new tab.
function FooterButton({ href, children }: { href: string; children: React.ReactNode }) {
    return (
        <a
            href={href}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/10 hover:bg-white/20 text-white text-sm transition-colors"
        >
            {children}
        </a>
    );
}

function FooterActionButton({
    onClick,
    disabled,
    children,
}: {
    onClick: () => void;
    disabled?: boolean;
    children: React.ReactNode;
}) {
    return (
        <button
            onClick={onClick}
            disabled={disabled}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/10 hover:bg-white/20 disabled:opacity-50 disabled:cursor-default text-white text-sm transition-colors"
        >
            {children}
        </button>
    );
}
