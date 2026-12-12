// Query-key factories for the auth domain. Only the sibling hook files use them, so the domain barrel leaves them out.

export const appPasswordKeys = {
    all: ['app-passwords'] as const,
    list: (userId: string) => [...appPasswordKeys.all, userId] as const,
};

export const browserKeys = {
    all: ['browsers'] as const,
    list: (userId: string) => [...browserKeys.all, userId] as const,
};

export const loginKeys = {
    all: ['logins'] as const,
    list: (userId: string) => [...loginKeys.all, userId] as const,
};

export const twoFactorKeys = {
    all: ['two-factor'] as const,
    enabled: (userId: string) => [...twoFactorKeys.all, userId] as const,
};

export const inviteKeys = {
    all: ['invite'] as const,
    validate: (token: string | undefined) => [...inviteKeys.all, 'validate', token] as const,
};
