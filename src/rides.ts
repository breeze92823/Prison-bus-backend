import type { Client } from "colyseus";

import { BUS_OPS, FACTS_MAX, FACT_HELD_PREFIX, FACT_KEY, FACT_VALUE_MAX, RIDE_BOUNDS, RIDE_REJOIN_MS, RIDE_SEATS } from "./constants.js";
import type { PlayerState, WorldState } from "./rooms/schema/WorldState.js";
import { finite } from "./sanitize.js";

// A team away on its ride shares one bus (client crew.js). Nothing is simulated here: one member's
// client (the `owner`: whoever has the wheel, or had it last) drives the bus and the others follow
// what it sends. This only keeps who is in the ride, hands out the wheel, and relays, bounded.
//
// Client -> server: wheel { take }, crew { pose }, bus { snapshot } (owner only), busOp { op, a, b }
// (to the owner: a teammate filling the tank, fixing a part), world { k, v, claim } (a fact of the
// shared world), ridePark (about to reload the page), rideRejoin { team } (back after it).
// Server -> client: rideState { team, owner, wheel, members, waiting }, crew { id, ...pose },
// bus { snapshot }, busOp { op, a, b }, world { k, v, by }, worldAll [{ k, v, by }].
//
// World facts go to every member, the sender included, in the order the server took them, so all
// clients apply the same history. A claim only sets a key that is free (unset, "" or already the
// sender's); a beaten claim is answered with what holds the key.

interface Ride {
  members: string[]; // session ids, in the order they joined the team (host first)
  away: Set<string>; // dropped, may still reconnect
  owner: string; // whose client drives the bus ("" = nobody yet)
  wheel: string; // who holds the driver's seat ("" = free)
  parked: number[]; // reloading members: each entry is when we stop waiting for one
  facts: Map<string, Fact>;
}

interface Fact {
  v: string | number;
  by: string; // the session that set it
}

export interface RideHost {
  state: WorldState;
  clientOf(sessionId: string): Client | undefined;
}

function send(client: Client | undefined, type: string, payload: unknown) {
  try {
    client?.send(type, payload);
  } catch {
    // Gone meanwhile.
  }
}

const clamp = (v: unknown, min: number, max: number, or = 0) => (finite(v) ? Math.min(max, Math.max(min, v)) : or);
const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);
const seatIndex = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < RIDE_SEATS ? v : -1);

// A teammate's feet: f = 1 in the bus frame, 0 in route coordinates.
function crewPose(raw: unknown) {
  const m = obj(raw);
  if (!m || !finite(m.x) || !finite(m.y) || !finite(m.z)) return null;
  const b = RIDE_BOUNDS;
  return {
    f: m.f === 1 ? 1 : 0,
    x: clamp(m.x, -b.xz, b.xz),
    y: clamp(m.y, -b.y, b.y),
    z: clamp(m.z, -b.xz, b.xz),
    yaw: clamp(m.yaw, -b.yaw, b.yaw),
    speed: clamp(m.speed, 0, b.speed),
    seat: seatIndex(m.seat),
    hide: m.hide === true,
    ready: m.ready === true,
  };
}

function busSnapshot(raw: unknown) {
  const m = obj(raw);
  if (!m || !finite(m.t) || !finite(m.x) || !finite(m.z) || !finite(m.h)) return null;
  if (m.ph !== "parked" && m.ph !== "trip" && m.ph !== "arrived") return null;
  const b = RIDE_BOUNDS;
  return {
    t: m.t,
    ph: m.ph,
    x: clamp(m.x, -b.xz, b.xz),
    z: clamp(m.z, -b.xz, b.xz),
    h: clamp(m.h, -b.yaw, b.yaw),
    v: clamp(m.v, -b.speed, b.speed),
    yr: clamp(m.yr, -10, 10),
    st: clamp(m.st, -1, 1),
    thr: clamp(m.thr, 0, 1),
    rpm: clamp(m.rpm, 0, 20000),
    door: m.door === true,
    run: m.run === true,
    fuel: clamp(m.fuel, 0, 10000),
    unl: m.unl === true,
    eng: clamp(m.eng, 0, 100, 100),
    tyres: [0, 1, 2, 3].map((i) => clamp((m.tyres as unknown[] | undefined)?.[i], 0, 100, 100)),
    cage: clamp(m.cage, 0, 100, 100),
    day: clamp(m.day, 1, 100000, 1),
    hours: clamp(m.hours, 0, 24),
  };
}

export class Rides {
  private rides = new Map<string, Ride>();

  constructor(private host: RideHost) {}

  private player(sid: string): PlayerState | undefined {
    return this.host.state.players.get(sid);
  }

  private rideOf(sid: string): [string, Ride] | null {
    const team = this.player(sid)?.team;
    const ride = team ? this.rides.get(team) : undefined;
    return ride?.members.includes(sid) ? [team!, ride] : null;
  }

  private present(ride: Ride) {
    return ride.members.filter((sid) => !ride.away.has(sid));
  }

  private others(ride: Ride, sid: string, type: string, payload: unknown) {
    for (const other of this.present(ride)) if (other !== sid) send(this.host.clientOf(other), type, payload);
  }

  // Keeps owner / wheel on members who are here, then tells everyone.
  private update(team: string, ride: Ride) {
    const here = this.present(ride);
    if (!here.includes(ride.wheel)) ride.wheel = "";
    if (!here.includes(ride.owner)) ride.owner = ride.wheel || here[0] || "";
    const msg = { team, owner: ride.owner, wheel: ride.wheel, members: ride.members, waiting: ride.parked.length };
    for (const sid of here) send(this.host.clientOf(sid), "rideState", msg);
  }

  private drop(team: string, ride: Ride) {
    if (!ride.members.length && !ride.parked.length) this.rides.delete(team);
    else this.update(team, ride);
  }

  // The pad's bus left with a team (pads.ts). A team of one rides alone: nothing to share.
  start(team: string, members: string[]) {
    if (members.length < 2) return;
    const ride: Ride = { members: [...members], away: new Set(), owner: members[0], wheel: "", parked: [], facts: new Map() };
    this.rides.set(team, ride);
    this.update(team, ride);
  }

  // Back in the lobby, or gone for good.
  leave(sid: string) {
    for (const [team, ride] of this.rides) {
      if (!ride.members.includes(sid)) continue;
      ride.members = ride.members.filter((m) => m !== sid);
      ride.away.delete(sid);
      this.giveBack(ride, sid);
      this.drop(team, ride);
    }
  }

  // The connection dropped (it may come back): the bus passes to someone who is here.
  away(sid: string) {
    const found = this.rideOf(sid);
    if (!found) return;
    found[1].away.add(sid);
    this.update(...found);
  }

  back(sid: string) {
    const found = this.rideOf(sid);
    if (!found?.[1].away.delete(sid)) return;
    this.update(...found);
    this.recap(found[1], sid); // what it missed while it was gone
  }

  // About to reload the page (another road length): keep a place in the ride for a while.
  park(client: Client, now = Date.now()) {
    const found = this.rideOf(client.sessionId);
    if (!found) return;
    const [team, ride] = found;
    ride.parked.push(now + RIDE_REJOIN_MS);
    ride.members = ride.members.filter((m) => m !== client.sessionId);
    this.giveBack(ride, client.sessionId);
    this.player(client.sessionId)!.team = "";
    this.drop(team, ride);
  }

  // The team id is only ever sent to its members: holding it is the ticket back in.
  rejoin(client: Client, raw: unknown) {
    const team = obj(raw)?.team;
    const p = this.player(client.sessionId);
    const ride = typeof team === "string" ? this.rides.get(team) : undefined;
    if (!p || !ride || !ride.parked.length || p.team) return;
    ride.parked.shift();
    p.team = team as string;
    p.onRoad = true;
    p.pad = -1;
    ride.members.push(client.sessionId);
    this.update(team as string, ride);
    this.recap(ride, client.sessionId);
  }

  // The driver's seat: whoever asks first holds it, and then drives the bus.
  wheel(client: Client, raw: unknown) {
    const found = this.rideOf(client.sessionId);
    if (!found) return;
    const [team, ride] = found;
    if (obj(raw)?.take === true) {
      if (!ride.wheel) ride.wheel = ride.owner = client.sessionId;
    } else if (ride.wheel === client.sessionId) ride.wheel = "";
    this.update(team, ride); // also answers a refused claim
  }

  crew(client: Client, raw: unknown) {
    const found = this.rideOf(client.sessionId);
    const pose = found && crewPose(raw);
    if (found && pose) this.others(found[1], client.sessionId, "crew", { id: client.sessionId, ...pose });
  }

  bus(client: Client, raw: unknown) {
    const found = this.rideOf(client.sessionId);
    if (!found || found[1].owner !== client.sessionId) return;
    const snap = busSnapshot(raw);
    if (snap) this.others(found[1], client.sessionId, "bus", snap);
  }

  busOp(client: Client, raw: unknown) {
    const found = this.rideOf(client.sessionId);
    const m = obj(raw);
    if (!found || !m || !(BUS_OPS as readonly unknown[]).includes(m.op)) return;
    const owner = found[1].owner;
    if (owner && owner !== client.sessionId) send(this.host.clientOf(owner), "busOp", { op: m.op, a: clamp(m.a, -1, 10000), b: clamp(m.b, -1, 10000) });
  }

  // A fact of the team's shared world.
  world(client: Client, raw: unknown) {
    const found = this.rideOf(client.sessionId);
    const m = obj(raw);
    if (!found || !m || typeof m.k !== "string" || !FACT_KEY.test(m.k)) return;
    const v = finite(m.v) ? m.v : typeof m.v === "string" && m.v.length <= FACT_VALUE_MAX ? m.v : null;
    if (v === null) return;
    const ride = found[1];
    const held = ride.facts.get(m.k);
    if (m.claim === true && held && held.v !== "" && held.by !== client.sessionId) return send(client, "world", { k: m.k, ...held });
    if (!held && ride.facts.size >= FACTS_MAX) return;
    this.tell(ride, m.k, { v, by: client.sessionId });
  }

  private tell(ride: Ride, k: string, fact: Fact) {
    ride.facts.set(k, fact);
    for (const sid of this.present(ride)) send(this.host.clientOf(sid), "world", { k, ...fact });
  }

  private giveBack(ride: Ride, sid: string) {
    for (const [k, fact] of ride.facts) if (k.startsWith(FACT_HELD_PREFIX) && fact.by === sid && fact.v !== "") this.tell(ride, k, { v: "", by: sid });
  }

  private recap(ride: Ride, sid: string) {
    if (ride.facts.size) send(this.host.clientOf(sid), "worldAll", [...ride.facts].map(([k, fact]) => ({ k, ...fact })));
  }

  // Stop waiting for reloaders who never came back.
  tick(now = Date.now()) {
    for (const [team, ride] of this.rides) {
      const left = ride.parked.filter((until) => until > now);
      if (left.length === ride.parked.length) continue;
      ride.parked = left;
      this.drop(team, ride);
    }
  }
}
