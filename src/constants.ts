// Keep in step with the client's src/config.js by hand.
// The slug registered on bloxity.io (client GAME_SLUG); BLOXITY_GAME_SLUG overrides it.
export const GAME_SLUG = "prison-bus";

// Players per room. The deploy workflow reads this line and sends it to Bloxity as `roomSize`.
export const ROOM_MAX_CLIENTS = 20;

// Longest accepted strings.
export const NAME_MAX = 64;
// Presence (presence.ts): the Bloxity avatar JSON relayed for the others to draw, and the pose
// bounds (|x|, |y|, |z| in lobby metres, the yard is ~190 m; speed in m/s).
export const AVATAR_MAX_LEN = 3000;
export const POSE_BOUNDS = { xyz: 1000, speed: 100 };

// Colyseus drops the whole connection for a WebSocket message above this (default 4 KB).
export const MAX_PAYLOAD_BYTES = 64 * 1024;

// How long a dropped connection (WiFi blip, backgrounded tab) may reconnect with the same session.
export const RECONNECT_SECONDS = 20;

// Close code sent to a session whose account joined again somewhere else (client net.js
// NET.replacedCode): that tab must not rejoin, or two tabs would keep evicting each other.
export const CLOSE_REPLACED = 4100;

// Upper bounds for saved values, so a forged payload cannot store a bogus number. Generous
// ceilings, not game rules.
export const CASH_MAX = 1e12; // $, with cents
export const COUNT_MAX = 1e9; // Wins, escapes
export const HUNGER_MAX = 100; // client HUNGER.max
export const PLAY_SECONDS_MAX = 31_536_000; // ~1 year

// Id lists (client economy.js: owned catalog items, claimed rewards, tools) and the bag of
// stackable items (client BAG_ORDER), with slack.
export const IDS_MAX = 256;
export const BAG_KINDS_MAX = 64;
export const BAG_COUNT_MAX = 9999;
// What can be equipped (client economy.js `equipped`).
export const EQUIP_SLOTS = ["weapon", "class", "vehicle"] as const;

// Leaderboards (leaderboard.ts; the client lobby's boards): the saved doc fields ranked
// (Most Wins, Most Escapes), rows per board and how often the lists are re-read and re-sent.
export const LEADERBOARD_STATS = ["wins", "escapes"] as const;
export type LeaderboardStat = (typeof LEADERBOARD_STATS)[number];
export const LEADERBOARD_SIZE = 10;
export const LEADERBOARD_EVERY_MS = 60 * 1000;

// Ids from the client's catalogs (items, tools, bag stacks): slugs, so nothing odd is stored.
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

// Local development only (not in production, no BLOXITY_GAME_ID): the dev-mode client's ids
// (`dev-...`) are believed without a token. Everyone else without a verified token is a guest.
export const DEV_ID_PREFIX = "dev-";

// A Boxity emote id relayed for the others to play ("" = stopped).
export const EMOTE_PATTERN = /^[A-Za-z0-9_-]{0,64}$/;

// Reports to Boxity (reporting.ts): its user ids, rows per request and how often.
export const BOXITY_USER_PREFIX = "legion_";
export const REPORT_BATCH = 200;
export const REPORT_SCORES_EVERY_MS = 15 * 1000;
export const REPORT_STATS_EVERY_MS = 60 * 1000;
export const BADGE_DECLARE_RETRY_MS = 60 * 1000;
