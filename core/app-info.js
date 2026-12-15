// What Coax calls itself when talking to Navidrome. Navidrome registers a
// "player" per client name and User-Agent name, so these must not vary between
// requests or releases, or users end up with a list of duplicate players.
export const CLIENT_NAME = 'Coax';
export const VERSION = '0.1.0';
export const USER_AGENT = `${CLIENT_NAME}/${VERSION}`;
export const API_VERSION = '1.16.1';
