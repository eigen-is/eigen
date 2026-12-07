// The domain of an address, in lower case as the server stores member domains and a sign-in provider's domain.

export function addressDomain(address: string): string {
    return address.slice(address.lastIndexOf('@') + 1).toLowerCase();
}
