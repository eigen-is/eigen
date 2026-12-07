// The domain of an address, in lower case as the server stores member domains and a sign-in provider's domain, and
// whether an address may sign in by SSO.

export function addressDomain(address: string): string {
    return address.slice(address.lastIndexOf('@') + 1).toLowerCase();
}

// Many mail servers read a quoted, tagged or routed local part as another mailbox, and a character past ASCII can
// lower-case into a plain one, so either would make a look-alike member.
export function isSsoAddress(address: string): boolean {
    return /^[\w-]+(\.[\w-]+)*@[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/.test(
        address,
    );
}
