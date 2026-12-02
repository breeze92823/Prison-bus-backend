import type { Client } from "colyseus";

import {
  COUNTDOWN_MS,
  DEPARTED_MS,
  FRIENDS_MAX,
  FULL_COUNTDOWN_MS,
  PAD_COUNT,
  RIDE_MODES,
  SETUP_MS,
  TEAM_MAX,
  type RideMode,
} from "./constants.js";
import { PadState, type PlayerState, type WorldState } from "./rooms/schema/WorldState.js";

// The lobby's bus pads, run here so every player in the room sees the same teams (client
// lobby/pads.js draws them, team.js talks to this).
//
//   open      -> the first player on it hosts: the Create Lobby panel opens for them (setup)
//   setup     -> OKAY (`createLobby`): the team is open to join until it leaves (count). Nobody else
//                may join during setup; the host closing the panel or SETUP_MS passing frees the pad
//   count     -> others join with the JOIN card, up to the host's size (Friends Only: the host's
//                Bloxity friends only). Leaving the pad leaves the team, at any time; nobody can be
//                kicked. The host leaving passes the team to the player who joined next.
//   departed  -> everyone in the team gets `depart` with one team id; the bay stays empty while the
//                bus drives off and a new one arrives, then it is open again
//
// Client -> server: enterPad { pad }, leavePad, createLobby { max, mode, friendsOnly, friends },
// cancelLobby. Server -> client: padJoined { pad, host }, padRefused { pad, reason: "setup" |
// "full" | "friends" | "busy" | "departed" }, padCancelled { pad, reason: "timeout" | "cancelled" },
// depart { pad, team, mode, members: [name] }.

export interface PadHost {
  state: WorldState;
  clientOf(sessionId: string): Client | undefined;
  // A bus left with this team (rides.ts shares its ride).
  departed?(team: string, members: string[]): void;
}

function send(client: Client | undefined, type: string, payload: unknown) {
  try {
    client?.send(type, payload);
  } catch {
    // Gone meanwhile.
  }
}

const isMode = (v: unknown): v is RideMode => typeof v === "string" && (RIDE_MODES as readonly string[]).includes(v);

export class Pads {
  // pad index -> the host's friend ids (Friends Only). Not synced: it only gates who may join.
  private friends = new Map<number, Set<string>>();

  constructor(private host: PadHost) {
    for (let i = 0; i < PAD_COUNT; i++) host.state.pads.push(new PadState());
  }

  private get pads() {
    return this.host.state.pads;
  }
  private player(sid: string): PlayerState | undefined {
    return this.host.state.players.get(sid);
  }
  // The team of pad i, in the order they joined (host first).
  private order = new Map<number, string[]>();
  members(i: number): string[] {
    return (this.order.get(i) ?? []).filter((sid) => this.player(sid)?.pad === i);
  }

  private reset(i: number, phase: "open" | "departed" = "open", now = Date.now()) {
    const b = this.pads[i];
    for (const sid of this.members(i)) this.player(sid)!.pad = -1;
    this.order.delete(i);
    this.friends.delete(i);
    b.phase = phase;
    b.host = b.hostName = "";
    b.count = 0;
    b.max = 4;
    b.mode = "normal";
    b.friendsOnly = false;
    b.cancelAt = 0;
    b.departAt = phase === "departed" ? now + DEPARTED_MS : 0;
  }

  enter(client: Client, raw: unknown) {
    const sid = client.sessionId;
    const p = this.player(sid);
    const i = typeof raw === "number" ? raw : (raw as { pad?: unknown })?.pad;
    if (!p || typeof i !== "number" || !Number.isInteger(i) || i < 0 || i >= PAD_COUNT) return;
    if (p.pad === i) return; // already in
    if (p.onRoad) return send(client, "padRefused", { pad: i, reason: "busy" });
    const b = this.pads[i];
    if (b.phase === "setup") return send(client, "padRefused", { pad: i, reason: "setup" });
    if (b.phase === "departed") return send(client, "padRefused", { pad: i, reason: "departed" });
    if (b.phase === "count") {
      if (b.count >= b.max) return send(client, "padRefused", { pad: i, reason: "full" });
      if (b.friendsOnly && !(p.accountId && this.friends.get(i)?.has(p.accountId))) return send(client, "padRefused", { pad: i, reason: "friends" });
    }
    if (p.pad >= 0) this.leave(sid);
    p.pad = i;
    const list = this.order.get(i) ?? [];
    list.push(sid);
    this.order.set(i, list);
    if (b.phase === "open") {
      b.phase = "setup";
      b.host = sid;
      b.hostName = p.username || "Player";
      b.count = 1;
      b.cancelAt = Date.now() + SETUP_MS;
      return send(client, "padJoined", { pad: i, host: true });
    }
    b.count = this.members(i).length;
    if (b.count >= b.max) b.departAt = Math.min(b.departAt, Date.now() + FULL_COUNTDOWN_MS);
    send(client, "padJoined", { pad: i, host: false });
  }

  // The player stepped off (or left the room, or went on a ride).
  leave(sid: string) {
    const p = this.player(sid);
    const i = p?.pad ?? -1;
    if (!p || i < 0) return;
    p.pad = -1;
    const b = this.pads[i];
    const rest = this.members(i);
    this.order.set(i, rest);
    if (!rest.length || b.phase === "setup") return this.reset(i);
    b.count = rest.length;
    if (b.host === sid) {
      // The team goes on under whoever joined next.
      b.host = rest[0];
      b.hostName = this.player(rest[0])?.username || "Player";
    }
  }

  // The host's OKAY in the Create Lobby panel.
  create(client: Client, raw: unknown) {
    const sid = client.sessionId;
    const p = this.player(sid);
    const i = p?.pad ?? -1;
    if (!p || i < 0) return;
    const b = this.pads[i];
    if (b.phase !== "setup" || b.host !== sid) return;
    const o = (raw ?? {}) as { max?: unknown; mode?: unknown; friendsOnly?: unknown; friends?: unknown };
    b.max = typeof o.max === "number" && Number.isInteger(o.max) ? Math.min(TEAM_MAX, Math.max(1, o.max)) : 4;
    b.mode = isMode(o.mode) ? o.mode : "normal";
    b.friendsOnly = o.friendsOnly === true;
    if (b.friendsOnly) {
      const ids = Array.isArray(o.friends) ? o.friends.filter((f): f is string => typeof f === "string" && f.length > 0 && f.length <= 128).slice(0, FRIENDS_MAX) : [];
      this.friends.set(i, new Set(ids));
    }
    b.phase = "count";
    b.cancelAt = 0;
    b.departAt = Date.now() + (b.max <= 1 ? FULL_COUNTDOWN_MS : COUNTDOWN_MS);
  }

  // The host closed the Create Lobby panel (EXIT / Esc): the pad is free again.
  cancel(client: Client) {
    const p = this.player(client.sessionId);
    const i = p?.pad ?? -1;
    if (!p || i < 0) return;
    const b = this.pads[i];
    if (b.phase === "setup" && b.host === client.sessionId) {
      this.reset(i);
      send(client, "padCancelled", { pad: i, reason: "cancelled" });
    } else this.leave(client.sessionId);
  }

  // Every PAD_TICK_MS: give up stale setups, send off teams whose time is up, bring buses back.
  tick(now = Date.now()) {
    this.host.state.serverTime = now;
    this.pads.forEach((b, i) => {
      if (b.phase === "setup" && now >= b.cancelAt) {
        const host = b.host;
        this.reset(i);
        send(this.host.clientOf(host), "padCancelled", { pad: i, reason: "timeout" });
      } else if (b.phase === "count" && now >= b.departAt) this.depart(i, now);
      else if (b.phase === "departed" && now >= b.departAt) this.reset(i);
    });
  }

  private depart(i: number, now: number) {
    const b = this.pads[i];
    const team = this.members(i);
    if (!team.length) return this.reset(i);
    const id = `t${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    const msg = { pad: i, team: id, mode: b.mode, members: team.map((sid) => this.player(sid)?.username || "Player") };
    for (const sid of team) {
      this.player(sid)!.team = id;
      send(this.host.clientOf(sid), "depart", msg);
    }
    this.reset(i, "departed", now);
    this.host.departed?.(id, team);
  }
}
