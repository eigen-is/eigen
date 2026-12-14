// A picture that can be changed: the photo being edited with a camera button that uploads a new one or removes it,
// such as on a contact card, the user's profile or a team's settings. It draws the photo the form holds, never one
// looked up.

import { cn } from '@workspace/ui/lib/utils';
import { Camera } from 'lucide-react';
import { useRef } from 'react';
import { Button } from './button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from './dropdown-menu';
import { UserAvatar } from './user/user-avatar';

export type AvatarEditorProps = {
    name: string;
    avatar: string;
    // The saved address, whose drawn picture shows while there is no photo, as everywhere else.
    email?: string;
    onUpload: (file: File) => void | Promise<void>;
    onRemove?: () => void | Promise<void>;
    className?: string;
};

export function AvatarEditor({ name, avatar, email, onUpload, onRemove, className }: AvatarEditorProps) {
    const fileInputRef = useRef<HTMLInputElement>(null);

    return (
        <div className={cn('group relative h-32 w-32', className)}>
            <UserAvatar name={name} avatar={avatar} email={email} className="h-full w-full" />

            <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    await onUpload(file);
                }}
            />

            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button
                        size="icon"
                        aria-label="Change avatar"
                        variant="secondary"
                        className="absolute bottom-1 right-1 rounded-full h-8 w-8 shadow-md opacity-80 hover:opacity-100"
                    >
                        <Camera className="h-4 w-4" />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => fileInputRef.current?.click()}>
                        Upload from files
                    </DropdownMenuItem>
                    {onRemove && (
                        <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" onSelect={() => onRemove()}>
                                Remove avatar
                            </DropdownMenuItem>
                        </>
                    )}
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    );
}
