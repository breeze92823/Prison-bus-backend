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

// --- Team pads (pads.ts; client lobby/pads.js + team.js + LOBBY_SETUP in config.js) -----------
// The lobby's bus pads, run here so everyone in the room sees the same teams. The first player on
// an open pad hosts (the Create Lobby panel), the others join with the JOIN card until it leaves.
export const PAD_COUNT = 5; // client lobby/pads.js PAD_X
export const TEAM_MAX = 8; // client LOBBY_SETUP.players.max
export const RIDE_MODES = ["normal", "hardcore", "quick"] as const; // client LOBBY_SETUP.modes
export type RideMode = (typeof RIDE_MODES)[number];
export const SETUP_MS = 60 * 1000; // the host's Create Lobby panel gives up after this
export const COUNTDOWN_MS = 15 * 1000; // OKAY -> the bus leaves (client LOBBY_SETUP.countdown)
export const FULL_COUNTDOWN_MS = 3 * 1000; // a team that fills up leaves at most this soon
export const DEPARTED_MS = 9 * 1000; // the bay is empty while the bus drives off and a new one comes
export const PAD_TICK_MS = 250;
export const FRIENDS_MAX = 500; // friend ids a host may send for a Friends Only team

// --- Team rides (rides.ts; client crew.js) ----------------------------------------------------
export const RIDE_SEATS = 64; // seat indices (client ridebus.js SEATS: 37)
export const RIDE_REJOIN_MS = 60 * 1000; // a member reloading for another road length is waited for
// Relayed positions: route coordinates (the road is ~100 km), speeds in m/s, headings in rad.
export const RIDE_BOUNDS = { xz: 200_000, y: 2000, yaw: 1000, speed: 100 };
// The team's shared world (depot parts, reports, roadblocks, camps): facts kept per ride.
export const FACT_KEY = /^[A-Za-z0-9:_.-]{1,48}$/;
export const FACT_VALUE_MAX = 64; // characters of a string value
export const FACTS_MAX = 2000;
// Keys that are given back when their holder leaves (a part carried in the depot).
export const FACT_HELD_PREFIX = "carry:";
// What a teammate may ask the bus's owner to do to the shared bus.
export const BUS_OPS = ["fuelAdd", "fuelSet", "fuelUnlimited", "fix", "cage"] as const;

// A Boxity emote id relayed for the others to play ("" = stopped).
export const EMOTE_PATTERN = /^[A-Za-z0-9_-]{0,64}$/;

// Reports to Boxity (reporting.ts): its user ids, rows per request and how often.
export const BOXITY_USER_PREFIX = "legion_";
export const REPORT_BATCH = 200;
export const REPORT_SCORES_EVERY_MS = 15 * 1000;
export const REPORT_STATS_EVERY_MS = 60 * 1000;
export const BADGE_DECLARE_RETRY_MS = 60 * 1000;
