// The shapes the Admin app works with: a row of its users and guests lists, and an organization's
// members and teams. The API builds them and the admin hooks hand them to the pages. isAdminRole is
// the one rule for which org role makes an admin, read by the API's guards and the browser alike.

export type OrgRole = 'owner' | 'admin' | 'member';

// The roles an admin can give; the owner's is set once, at setup.
export type AssignableRole = Exclude<OrgRole, 'owner'>;

export function isAdminRole(role: string | null | undefined): boolean {
    return role === 'admin' || role === 'owner';
}

export type AdminUserRow = {
    id: string;
    name: string;
    email: string;
    role: OrgRole | null; // null = orphan (no organization)
    createdAt: Date;
    lastActiveAt: Date | null; // max(lastLoginAt, MAX(session.updatedAt)); null = never seen
    teams: Pick<OrgTeam, 'id' | 'name'>[]; // the org's teams the user is a member of
    sso?: 'linked' | 'allowed' | 'eligible'; // only for a plain member on a proven sign-in provider's domain
    promotionNeedsPassword: boolean; // making them an admin sets a password first
};

export type OrgMember = {
    id: string;
    userId: string;
    role: OrgRole;
    email: string;
    name: string;
    createdAt: Date;
};

export type OrgTeam = {
    id: string;
    name: string;
    createdAt: Date;
    updatedAt?: Date;
};
