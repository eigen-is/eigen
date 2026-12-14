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
import { Button } from '@workspace/ui/components/button';
import { Input } from '@workspace/ui/components/input';
import { LoadingState, PageForm, SettingsSection } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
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
        await updateSettings.mutateAsync({ landing: { ...draft, links: draft.links && normalizeLinks(draft.links) } });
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
                        <div key={i} className="flex items-center gap-2">
                            <Input
                                placeholder="Title"
                                maxLength={LANDING_LINK_TITLE_MAX_LENGTH}
                                value={link.title}
                                onChange={(e) => patchLink(i, { title: e.target.value })}
                            />
                            <Input
                                placeholder="https://..."
                                maxLength={LANDING_LINK_URL_MAX_LENGTH}
                                value={link.url}
                                onChange={(e) => patchLink(i, { url: e.target.value })}
                            />
                            <TooltipButton
                                icon={Trash2}
                                tooltipText={`Remove ${link.title.trim() || link.url.trim() || 'empty link'}`}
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

// The server refuses an empty title or URL and a URL without http:// or https://, so a save mends what it can first.
function normalizeLinks(links: readonly LandingLink[]): LandingLink[] {
    return links
        .map((link) => ({ title: link.title.trim(), url: link.url.trim() }))
        .filter((link) => link.title !== '' && link.url !== '')
        .map((link) => {
            const scheme = link.url.match(/^https?:\/\//i)?.[0];
            return scheme
                ? { ...link, url: scheme.toLowerCase() + link.url.slice(scheme.length) }
                : { ...link, url: `https://${link.url}` };
        });
}
