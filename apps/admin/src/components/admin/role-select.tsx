// The select that makes an account a member or an admin, such as in the Create user dialog and in the form on a user's
// detail, and the name of each role for a place that shows it as text, such as the users list. The select offers only
// the roles an admin may give, so the owner's role is never among them.

import type { AssignableRole, OrgRole } from '@workspace/lib/types/admin';
import { OptionSelect } from '@workspace/ui/components/option-select';

export const ROLE_LABELS: Record<OrgRole, string> = { owner: 'Owner', admin: 'Admin', member: 'Member' };

const ROLE_OPTIONS = (['member', 'admin'] as const).map((value) => ({ value, label: ROLE_LABELS[value] }));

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
    return <OptionSelect id={id} value={value} onChange={onChange} options={ROLE_OPTIONS} className={className} />;
}
