import { Room, Client, CloseCode } from "colyseus";
import { WorldState, PlayerState } from "./schema/WorldState.js";
import { CLOSE_REPLACED, DEV_ID_PREFIX, EMOTE_PATTERN, LEADERBOARD_EVERY_MS, NAME_MAX, PAD_TICK_MS, RECONNECT_SECONDS, ROOM_MAX_CLIENTS } from "../constants.js";
import { verifyAdReward, verifyToken } from "../boxity.js";
import { trackPlayer, trackSave, untrackPlayer } from "../reporting.js";
import { getPlayers, type PlayerDoc } from "../db.js";
import { sanitizeProgress } from "../sanitize.js";
import { applyAvatar, applyPose, applyStatus } from "../presence.js";
import { ranksOf, topBoards } from "../leaderboard.js";
import { Pads } from "../pads.js";
import { Rides } from "../rides.js";

function sanitizeName(raw: unknown): string {
  return typeof raw === "string" ? raw.slice(0, NAME_MAX) : "";
}

// Who a client says it is. Only the token counts; userId is read in local development alone.
interface Claim {
  username?: string;
  userId?: string;
  token?: string;
}

interface JoinOptions extends Claim {
  pose?: unknown;
  status?: unknown;
  avatar?: string;
}

const devIdsAllowed = () => process.env.NODE_ENV !== "production" && !process.env.BLOXITY_GAME_ID;

/**
 * Room every client joins via `client.joinOrCreate("world", { token, username })`. Verifies the
 * Boxity game token (boxity.ts), loads and saves that account's progress (MongoDB, see db.ts) and
 * relays the roster the others draw in the lobby, and runs the lobby's bus pads (pads.ts: who hosts,
 * who joined which team, when it leaves). The game is client-authoritative: no gameplay
 * rules live here, saves are only bounded (sanitize.ts). Full rooms spill into a fresh one
 * automatically (maxClients).
 */
export class WorldRoom extends Room<{ state: WorldState }> {
  state = new WorldState();
  maxClients = ROOM_MAX_CLIENTS;

  // sessionId -> verified account id: what this room's Mongo reads/writes go by. Guests have no entry.
  userIds = new Map<string, string>();

  // sessionId -> how many times it has stated an identity: an answer to an older one is dropped.
  private claims = new Map<string, number>();
  // sessionIds with a rewarded-ad check in flight.
  private verifying = new Set<string>();
  // sessionIds whose current identity's save has been read: only these may write. A save sent
  // before the load answered would overwrite the stored progress with a fresh player's defaults.
  private loaded = new Set<string>();

  private clientOf = (sid: string) => this.clients.find((c) => c.sessionId === sid);
  // Teams away on a shared ride (rides.ts).
  rides = new Rides({ state: this.state, clientOf: this.clientOf });
  // The lobby's bus pads and their teams (pads.ts).
  pads = new Pads({ state: this.state, clientOf: this.clientOf, departed: (team, members) => this.rides.start(team, members) });

  messages = {
    // Debounced push of the client's whole progress. Upserts, so a first save creates the document.
    saveProgress: async (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      const patch = sanitizeProgress(msg);
      if (!p || !patch || !this.loaded.has(client.sessionId)) return;

      const userId = this.userIds.get(client.sessionId);
      if (!userId) return;
      const players = getPlayers();
      if (!players) return; // Mongo unset/unreachable -- degrade silently
      try {
        await players.updateOne(
          { _id: userId },
          {
            // Display name comes from this connection's own PlayerState, not `msg`.
            $set: { ...patch, username: p.username || "Player", updatedAt: new Date() },
            $setOnInsert: { version: 1 },
          },
          { upsert: true },
        );
        trackSave(userId, patch);
      } catch (err) {
        console.warn("[WorldRoom] saveProgress failed", err);
      }
    },
    // Presence (presence.ts): the sender's pose ~10x/s, what it is doing and its Bloxity look,
    // relayed through the roster so everyone draws them in the lobby (client remotePlayers.js).
    pose: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyPose(p, msg);
    },
    status: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      const wasOnRoad = p.onRoad;
      applyStatus(p, msg);
      if (p.onRoad) this.pads.leave(client.sessionId); // gone on a ride: out of any pad's team
      else if (wasOnRoad) {
        this.rides.leave(client.sessionId); // back in the lobby: out of the ride
        p.team = "";
      }
    },
    // Team pads (pads.ts).
    enterPad: (client: Client, msg: unknown) => this.pads.enter(client, msg),
    leavePad: (client: Client) => this.pads.leave(client.sessionId),
    createLobby: (client: Client, msg: unknown) => this.pads.create(client, msg),
    cancelLobby: (client: Client) => this.pads.cancel(client),
    // A team's shared ride (rides.ts).
    wheel: (client: Client, msg: unknown) => this.rides.wheel(client, msg),
    crew: (client: Client, msg: unknown) => this.rides.crew(client, msg),
    bus: (client: Client, msg: unknown) => this.rides.bus(client, msg),
    busOp: (client: Client, msg: unknown) => this.rides.busOp(client, msg),
    world: (client: Client, msg: unknown) => this.rides.world(client, msg),
    ridePark: (client: Client) => this.rides.park(client),
    rideRejoin: (client: Client, msg: unknown) => this.rides.rejoin(client, msg),
    setAvatar: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyAvatar(p, msg);
    },
    // A Boxity emote picked or stopped (""): relayed through the roster.
    emote: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      const id = (msg as { id?: unknown })?.id;
      if (!p || typeof id !== "string" || !EMOTE_PATTERN.test(id)) return;
      p.emote = id;
      p.emoteSeq = (p.emoteSeq + 1) & 0xffff;
    },
    // A rewarded ad was watched: Boxity checks the single-use token, and only for the account it
    // was watched by. Answered with `adResult` { nonce, ok }; the client grants the reward.
    adReward: async (client: Client, msg: { rewardToken?: unknown; placement?: unknown; nonce?: unknown }) => {
      const nonce = msg?.nonce;
      const sid = client.sessionId;
      if (typeof nonce !== "number" || !this.state.players.has(sid)) return;
      if (this.verifying.has(sid)) return client.send("adResult", { nonce, ok: false });
      this.verifying.add(sid);
      try {
        const r = await verifyAdReward(msg.rewardToken);
        const ok = r.valid && (!r.userId || r.userId === this.userIds.get(sid));
        if (this.state.players.has(sid)) client.send("adResult", { nonce, ok });
      } finally {
        this.verifying.delete(sid);
      }
    },
    // Re-states identity after a login/logout that happens AFTER join (a guest who signs in
    // mid-session): answered with progress / noProgress / serverError for the new identity. With
    // only a username it renames a guest (an account's name is the verified one).
    identify: (client: Client, msg: Claim) => {
      const p = this.state.players.get(client.sessionId);
      if (!p || !msg) return;
      const restated = typeof msg.userId === "string" || typeof msg.token === "string";
      if (typeof msg.username === "string" && (restated || !this.userIds.has(client.sessionId))) p.username = sanitizeName(msg.username);
      if (restated) void this.identifyAs(client, p, msg);
    },
  };

  // Leaderboards (leaderboard.ts): everyone gets the top lists + their own ranks every
  // LEADERBOARD_EVERY_MS, and once right after their save loads.
  onCreate() {
    this.clock.setInterval(() => {
      for (const c of this.clients) void this.sendLeaderboard(c);
    }, LEADERBOARD_EVERY_MS);
    this.pads.tick();
    this.clock.setInterval(() => {
      this.pads.tick();
      this.rides.tick();
    }, PAD_TICK_MS);
  }

  // `leaderboard` { boards: { wins|escapes: [{ name, value }] }, ranks: { stat: n | null } }.
  private async sendLeaderboard(client: Client) {
    const userId = this.userIds.get(client.sessionId) ?? "";
    const [boards, ranks] = await Promise.all([topBoards(), ranksOf(userId)]);
    if (!this.state.players.has(client.sessionId)) return;
    try {
      client.send("leaderboard", { boards, ranks });
    } catch {
      // Gone meanwhile.
    }
  }

  onJoin(client: Client, options?: JoinOptions) {
    const p = new PlayerState();
    p.username = sanitizeName(options?.username);
    // Presence from the join options, so the others draw the newcomer right away.
    applyPose(p, options?.pose);
    applyStatus(p, options?.status);
    applyAvatar(p, options);
    this.state.players.set(client.sessionId, p);
    void this.identifyAs(client, p, options ?? {});
  }

  // A deliberate `room.leave()` closes with CONSENTED -- drop the player at once, as is a session
  // this room evicted. Anything else (WiFi blip, backgrounded tab) gets RECONNECT_SECONDS to
  // reconnect with the same session.
  async onLeave(client: Client, code?: number) {
    // Nobody waits on a pad for a player who dropped: their place in the team frees up at once.
    this.pads.leave(client.sessionId);
    if (code !== CloseCode.CONSENTED && code !== CLOSE_REPLACED) {
      this.rides.away(client.sessionId); // a teammate takes the bus over meanwhile
      try {
        await this.allowReconnection(client, RECONNECT_SECONDS);
        this.rides.back(client.sessionId);
        return;
      } catch {
        // Never came back.
      }
    }
    void this.stampLastSeen(client.sessionId);
    this.forgetSession(client.sessionId);
  }

  // Server-clock "last seen" for a player who has really gone. Call before forgetSession.
  private async stampLastSeen(sessionId: string) {
    const userId = this.userIds.get(sessionId);
    const players = getPlayers();
    if (!userId || !players) return;
    try {
      await players.updateOne({ _id: userId }, { $set: { lastSeen: Date.now() } });
    } catch (err) {
      console.warn("[WorldRoom] stampLastSeen failed", err);
    }
  }

  // Drops a session's per-connection bookkeeping.
  private forgetSession(sessionId: string) {
    this.pads.leave(sessionId);
    this.rides.leave(sessionId);
    this.release(sessionId);
    this.state.players.delete(sessionId);
    this.claims.delete(sessionId);
    this.loaded.delete(sessionId);
  }

  // The session stops being its account.
  private release(sessionId: string) {
    const userId = this.userIds.get(sessionId);
    if (!userId) return;
    this.userIds.delete(sessionId);
    untrackPlayer(userId);
  }

  // Works out who a client is and loads that account's save. Called from onJoin and `identify`.
  private async identifyAs(client: Client, p: PlayerState, claim: Claim) {
    const sid = client.sessionId;
    const turn = (this.claims.get(sid) ?? 0) + 1;
    this.claims.set(sid, turn);
    this.loaded.delete(sid); // no writes until the new identity's save is read
    const current = () => this.state.players.get(sid) === p && this.claims.get(sid) === turn;

    let userId = "";
    let unreachable = false;
    if (typeof claim.token === "string" && claim.token) {
      const verdict = await verifyToken(claim.token);
      if (!current()) return;
      if (verdict.ok) {
        userId = verdict.userId;
        if (verdict.username) p.username = sanitizeName(verdict.username);
      } else unreachable = verdict.unreachable;
    } else if (devIdsAllowed() && typeof claim.userId === "string" && claim.userId.startsWith(DEV_ID_PREFIX)) {
      userId = claim.userId.slice(0, 128);
    }
    this.assign(sid, p, userId);
    // Boxity could not be asked: this may be an account, so nothing is promised or written.
    if (unreachable) return client.send("serverError", {});
    await this.loadProgress(client, userId, p, current);
  }

  private assign(sessionId: string, p: PlayerState, userId: string) {
    if (userId !== (this.userIds.get(sessionId) ?? "")) this.release(sessionId);
    p.signedIn = !!userId;
    p.accountId = userId;
    if (userId) {
      // Evict any OTHER live session already claiming this account, so one account never has
      // two racing Mongo writers (a crashed tab lingers up to RECONNECT_SECONDS via
      // allowReconnection in onLeave).
      for (const [sid, uid] of this.userIds) {
        if (sid === sessionId || uid !== userId) continue;
        this.forgetSession(sid);
        const stale = this.clients.find((c) => c.sessionId === sid);
        if (stale) {
          try {
            stale.leave(CLOSE_REPLACED);
          } catch {
            // Already gone -- nothing to clean up.
          }
        }
      }
      this.userIds.set(sessionId, userId);
    }
  }

  // Sends the saved doc to just this client so it can hydrate its state ("progress"), or
  // "noProgress" { persisted } when there is nothing to load: persisted true = a new account whose
  // first save will be stored; false = a guest or no database, nothing will be. A failed read sends
  // "serverError" and keeps saving off, so a save that could not be read is never overwritten.
  private async loadProgress(client: Client, userId: string, p: PlayerState, current: () => boolean) {
    const players = getPlayers();
    let doc: PlayerDoc | null = null;
    if (userId && players) {
      try {
        doc = await players.findOne({ _id: userId });
      } catch (err) {
        console.warn("[WorldRoom] loadProgress failed", err);
        client.send("serverError", {});
        return;
      }
    }
    // The player may have left, or switched identity again, while the read was in flight.
    if (!current() || (this.userIds.get(client.sessionId) ?? "") !== userId) return;

    this.loaded.add(client.sessionId);
    if (userId && players) trackPlayer(userId, doc);
    if (!doc) client.send("noProgress", { persisted: !!(userId && players) });
    else client.send("progress", sanitizeProgress(doc) ?? {});
    void this.sendLeaderboard(client);
  }
}
