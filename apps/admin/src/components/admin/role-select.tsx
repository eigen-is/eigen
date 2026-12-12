// The select that makes an account a member or an admin, such as in the Create user dialog and in the form on a user's
// detail, where the view shows the same label as text. It offers only the roles an admin may give, so the owner's role
// is never among them.

import type { AssignableRole } from '@workspace/lib/types/admin';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select';

export const ROLE_LABELS: Record<AssignableRole, string> = { member: 'Member', admin: 'Admin' };

export function RoleSelect({
    id,
    value,
    onChange,
    className,
}: {
    id: string;
    value: AssignableRole;
    onChange: (role: AssignableRole) => void;
    className?: string;
}) {
    return (
        // The two items below are the whole of what this can hand back.
        <Select value={value} onValueChange={(next) => onChange(next === 'admin' ? 'admin' : 'member')}>
            <SelectTrigger id={id} className={className}>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <SelectItem value="member">{ROLE_LABELS.member}</SelectItem>
                <SelectItem value="admin">{ROLE_LABELS.admin}</SelectItem>
            </SelectContent>
        </Select>
    );
}
