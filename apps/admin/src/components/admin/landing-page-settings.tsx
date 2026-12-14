// The owner's Landing page settings: whether the public landing page shows the install line, and the extra buttons
// beside its Log in, each a title and a web address. Changes collect in a draft on a PageForm and save together
// through the server-settings hooks. The Landing page route shows it.

import {
    LANDING_LINK_TITLE_MAX_LENGTH,
    LANDING_LINK_URL_MAX_LENGTH,
    LANDING_LINKS_MAX,
} from '@workspace/lib/constants/settings';
import { useServerSettings, useUpdateServerSettings } from '@workspace/lib/settings';
import type { LandingLink, ServerSettings } from '@workspace/lib/types/settings';
import { FIELD_MESSAGES } from '@workspace/lib/validation';
import { Button } from '@workspace/ui/components/button';
import { LoadingState, PageForm, SettingsSection } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { RequiredTextField } from '@workspace/ui/components/required-text-field';
import { Separator } from '@workspace/ui/components/separator';
import { Plus, Trash2 } from 'lucide-react';
import { usePageDraft } from './hooks/use-page-draft';
import { SwitchRow } from './switch-row';

export function LandingPageSettingsPage() {
    const { data: settings, isLoading } = useServerSettings();

    if (isLoading || !settings) {
        return <LoadingState />;
    }
    return <LandingPageSettingsForm landing={settings.landing} />;
}

// Mounted once the settings have loaded, so the draft starts from them.
function LandingPageSettingsForm({ landing }: { landing: ServerSettings['landing'] }) {
    const updateSettings = useUpdateServerSettings();
    const { draft, setDraft, current, changed, reset } = usePageDraft(landing, (loaded, patch) => ({
        links: patch.links ?? loaded.links,
        showInstall: patch.showInstall ?? loaded.showInstall,
    }));

    const updateLinks = (links: LandingLink[]) => setDraft((prev) => ({ ...prev, links }));
    const patchLink = (index: number, patch: Partial<LandingLink>) =>
        updateLinks(current.links.map((link, i) => (i === index ? { ...link, ...patch } : link)));

    const handleSave = async () => {
        const links = draft.links?.map(normalizeLink);
        if (links?.some((link) => !link.title || !link.url)) return false;
        await updateSettings.mutateAsync({ landing: { ...draft, links } });
        reset();
    };

    return (
        <PageForm changed={changed} onSubmit={handleSave} onReset={reset}>
            <SettingsSection title="Install section">
                <SwitchRow
                    label="Show install section"
                    description="Adds the install instructions to the public landing page."
                    checked={current.showInstall}
                    onChange={(showInstall) => setDraft((prev) => ({ ...prev, showInstall }))}
                />
            </SettingsSection>

            <Separator />

            <SettingsSection
                title="Buttons"
                description="Extra buttons on the public landing page, each with a title and a web address."
            >
                <div className="space-y-3">
                    {current.links.map((link, i) => (
                        <div key={i} className="flex items-start gap-2">
                            <RequiredTextField
                                label="Title"
                                labelClassName="sr-only"
                                placeholder="Title"
                                maxLength={LANDING_LINK_TITLE_MAX_LENGTH}
                                value={link.title}
                                onChange={(title) => patchLink(i, { title })}
                                message={FIELD_MESSAGES.titleMissing}
                            />
                            <RequiredTextField
                                label="Web address"
                                labelClassName="sr-only"
                                placeholder="https://..."
                                maxLength={LANDING_LINK_URL_MAX_LENGTH}
                                value={link.url}
                                onChange={(url) => patchLink(i, { url })}
                                message="Add a web address"
                            />
                            <TooltipButton
                                icon={Trash2}
                                tooltipText={`Remove ${link.title.trim() || link.url.trim() || 'empty link'}`}
                                className="mt-0.5"
                                onClick={() => updateLinks(current.links.filter((_, j) => j !== i))}
                            />
                        </div>
                    ))}
                    {current.links.length < LANDING_LINKS_MAX && (
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => updateLinks([...current.links, { title: '', url: '' }])}
                        >
                            <Plus className="h-4 w-4 mr-1" />
                            Add button
                        </Button>
                    )}
                </div>
            </SettingsSection>
        </PageForm>
    );
}

// The server refuses a URL without http:// or https:// in lower case, so a save mends that first.
function normalizeLink(link: LandingLink): LandingLink {
    const title = link.title.trim();
    const url = link.url.trim();
    if (!url) return { title, url };
    const scheme = url.match(/^https?:\/\//i)?.[0];
    return { title, url: scheme ? scheme.toLowerCase() + url.slice(scheme.length) : `https://${url}` };
}
