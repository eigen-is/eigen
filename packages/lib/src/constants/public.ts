// The limits of the routes that need no login, which the public pages' own code keeps to as well.

// Server-side cap on POST /p/users batch lookups (unauthenticated endpoint). The client-side
// user batcher chunks its requests to this size, so route schema and batcher can't drift apart.
export const MAX_PUBLIC_USERS_PER_BATCH = 100;

// What a visitor writes beside their address to join the waitlist.
export const WAITLIST_NOTES_MAX_LENGTH = 1000;
