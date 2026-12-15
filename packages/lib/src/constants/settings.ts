// The bounds on the server and team settings that the settings and setup routes enforce and the Admin app's forms
// show, such as the longest organization name, the smallest storage budget, how many buttons the landing page may
// carry and how long an idle guest is kept.

export const ORG_NAME_MAX_LENGTH = 100;
// The name the server's own mail comes from.
export const SENDER_NAME_MAX_LENGTH = 100;

// The smallest storage budget in MB: a server default, a team's override or a team mount's size.
export const QUOTA_MIN_MB = 10;

// After how many idle days a guest account is deleted.
export const GUEST_INACTIVITY_DAYS_MIN = 1;
export const GUEST_INACTIVITY_DAYS_MAX = 365;

// How many extra addresses a team may have beside its main one.
export const TEAM_ALIASES_MAX = 30;

export const LANDING_LINKS_MAX = 20;
export const LANDING_LINK_TITLE_MAX_LENGTH = 80;
export const LANDING_LINK_URL_MAX_LENGTH = 2048;

// How many whole days the security log keeps. One save must not empty the log within days, the line of that save
// included.
export const SECURITY_LOG_DAYS_MIN = 30;
export const SECURITY_LOG_DAYS_MAX = 365;
