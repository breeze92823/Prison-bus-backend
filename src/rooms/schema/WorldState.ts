import { schema, t, type SchemaType } from "@colyseus/schema";

// The live roster: who is in the room. Durable progress lives in Mongo (src/db.ts).
// To sync something new about a player, add a field here and accept it in a WorldRoom message.
export const PlayerState = schema(
  {
    username: t.string().default(""), // the verified Boxity name; a guest's is whatever the client says
    signedIn: t.boolean().default(false), // a verified account: only these players are saved
    accountId: t.string().default(""), // its Boxity user id (chat messages are matched on it), "" = guest
    // Presence (presence.ts, `pose` / `status` / `setAvatar`): what the others draw in the lobby.
    x: t.float32().default(0), // feet position, lobby coordinates
    y: t.float32().default(0),
    z: t.float32().default(0),
    yaw: t.float32().default(0), // facing, rad
    speed: t.float32().default(0), // m/s, for the walk animation and dead reckoning
    onRoad: t.boolean().default(false), // on a ride, so not in the lobby
    held: t.string().default(""), // hotbar item in hand (client item id), "" = none
    avatar: t.string().default(""), // Bloxity look JSON { equipped, proportions, outfitKey }, "" = default
    emote: t.string().default(""), // Boxity emote being played, "" = none
    emoteSeq: t.uint16().default(0), // counts picks, so the same emote can restart
    // Team pads (pads.ts): the pad this player is in the team of (-1 = none), and the team they
    // left with ("" = none; set when the bus departs, cleared back in the lobby).
    pad: t.int8().default(-1),
    team: t.string().default(""),
  },
  "PlayerState",
);
export type PlayerState = SchemaType<typeof PlayerState>;

// One bus pad in the lobby (pads.ts). phase:
//   "open"      nobody on it ("OPEN / Step on to create a lobby")
//   "setup"     the host has the Create Lobby panel open; nobody else may join yet
//   "count"     the team is open to join until departAt ("Starting in n")
//   "departed"  the bus has left; a new one arrives at departAt
export const PadState = schema(
  {
    phase: t.string().default("open"),
    host: t.string().default(""), // sessionId
    hostName: t.string().default(""),
    max: t.uint8().default(4), // team size the host picked
    count: t.uint8().default(0), // players in the team
    mode: t.string().default("normal"), // client LOBBY_SETUP.modes id
    friendsOnly: t.boolean().default(false),
    departAt: t.float64().default(0), // server epoch ms (count: the bus leaves; departed: a new one is back)
    cancelAt: t.float64().default(0), // server epoch ms the setup gives up
  },
  "PadState",
);
export type PadState = SchemaType<typeof PadState>;

export const WorldState = schema(
  {
    players: t.map(PlayerState), // keyed by sessionId
    pads: t.array(PadState), // PAD_COUNT bus pads
    serverTime: t.float64().default(0), // server epoch ms, every pad tick (the client's clock offset)
  },
  "WorldState",
);
export type WorldState = SchemaType<typeof WorldState>;
