import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import type { WorldRoom } from "../src/rooms/WorldRoom.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

function inbox(client: any) {
  const got: Record<string, any[]> = {};
  for (const type of ["padJoined", "depart", "rideState", "crew", "bus", "busOp", "world", "worldAll"]) client.onMessage(type, (m: any) => (got[type] ??= []).push(m));
  return got;
}
const last = (list?: any[]) => list?.[list.length - 1];
const snap = { t: 1, ph: "trip", x: 3, z: 1500, h: 0.1, v: 12, door: true, run: true, fuel: 40, eng: 90, tyres: [100, 90, 80, 70], cage: 100, day: 1, hours: 9 };

describe("team rides", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  // A team of two (host a) that has just left on its ride, plus c, a bystander.
  async function departed() {
    const room = (await colyseus.createRoom<WorldState>("world", {})) as unknown as WorldRoom & { state: WorldState };
    const join = async (id: string) => {
      const c = await colyseus.connectTo(room as any, { userId: id, username: id });
      return { c, got: inbox(c), sid: c.sessionId };
    };
    const a = await join("guest-a");
    const b = await join("guest-b");
    const c = await join("guest-c");
    await sleep(50);
    a.c.send("enterPad", { pad: 0 });
    await sleep(50);
    a.c.send("createLobby", { max: 4, mode: "normal" });
    await sleep(50);
    b.c.send("enterPad", { pad: 0 });
    await sleep(50);
    room.pads.tick(room.state.pads[0].departAt + 1);
    await sleep(80);
    return { room, join, a, b, c, team: room.state.players.get(a.sid)!.team };
  }

  it("tells the team who is in the ride, with the host owning the bus", async () => {
    const { a, b, c, team } = await departed();
    assert.deepStrictEqual(last(b.got.rideState), { team, owner: a.sid, wheel: "", members: [a.sid, b.sid], waiting: 0 });
    assert.strictEqual(c.got.rideState, undefined);
  });

  it("relays teammates' poses to the team only, bounded", async () => {
    const { a, b, c } = await departed();
    a.c.send("crew", { f: 1, x: 1, y: 0.4, z: 99999999, yaw: 1, speed: 3, seat: 2, ready: true });
    c.c.send("crew", { x: 0, y: 0, z: 0 });
    await sleep(80);
    assert.deepStrictEqual(last(b.got.crew), { id: a.sid, f: 1, x: 1, y: 0.4, z: 200000, yaw: 1, speed: 3, seat: 2, hide: false, ready: true });
    assert.strictEqual(a.got.crew, undefined);
    assert.strictEqual(c.got.crew, undefined);
  });

  it("takes the bus from its owner only, and hands the wheel to one at a time", async () => {
    const { a, b } = await departed();
    b.c.send("bus", snap);
    await sleep(80);
    assert.strictEqual(a.got.bus, undefined, "b does not drive");
    a.c.send("bus", snap);
    await sleep(80);
    assert.deepStrictEqual([last(b.got.bus).x, last(b.got.bus).tyres], [3, [100, 90, 80, 70]]);

    b.c.send("wheel", { take: true });
    await sleep(50);
    a.c.send("wheel", { take: true });
    await sleep(80);
    assert.deepStrictEqual([last(a.got.rideState).wheel, last(a.got.rideState).owner], [b.sid, b.sid]);
    b.c.send("wheel", { take: false });
    await sleep(80);
    assert.deepStrictEqual([last(a.got.rideState).wheel, last(a.got.rideState).owner], ["", b.sid], "the last driver keeps the bus");

    a.c.send("busOp", { op: "fuelAdd", a: 5 });
    a.c.send("busOp", { op: "nonsense" });
    await sleep(80);
    assert.deepStrictEqual(b.got.busOp, [{ op: "fuelAdd", a: 5, b: 0 }]);
  });

  it("passes the bus on when its owner goes back to the lobby", async () => {
    const { room, a, b } = await departed();
    a.c.send("status", { onRoad: true });
    await sleep(50);
    a.c.send("status", { onRoad: false });
    await sleep(80);
    assert.deepStrictEqual(last(b.got.rideState).members, [b.sid]);
    assert.strictEqual(last(b.got.rideState).owner, b.sid);
    assert.strictEqual(room.state.players.get(a.sid)!.team, "");
  });

  it("shares world facts with the whole team, first claim wins", async () => {
    const { a, b, c } = await departed();
    a.c.send("world", { k: "rep:3:0", v: "cuffs|5", claim: true });
    await sleep(50);
    b.c.send("world", { k: "rep:3:0", v: "no", claim: true });
    b.c.send("world", { k: "bad key!", v: 1 });
    c.c.send("world", { k: "hz:1:c", v: "paid" });
    await sleep(80);
    const won = { k: "rep:3:0", v: "cuffs|5", by: a.sid };
    assert.deepStrictEqual(a.got.world, [won]);
    assert.deepStrictEqual(b.got.world, [won, won], "the beaten claim is answered with the holder");
    assert.strictEqual(c.got.world, undefined);
  });

  it("gives back a carried part when its carrier leaves, and recaps for a rejoiner", async () => {
    const { join, a, b, team } = await departed();
    b.c.send("world", { k: "carry:t1", v: "x", claim: true });
    a.c.send("world", { k: "search:2", v: 1 });
    await sleep(80);
    b.c.send("ridePark");
    await sleep(80);
    assert.deepStrictEqual(last(a.got.world), { k: "carry:t1", v: "", by: b.sid });
    await b.c.leave();
    const again = await join("guest-b2");
    await sleep(50);
    again.c.send("rideRejoin", { team });
    await sleep(80);
    assert.deepStrictEqual(again.got.worldAll[0].map((f: any) => f.k).sort(), ["carry:t1", "search:2"]);
  });

  it("keeps a place for a member who reloads, and only for them", async () => {
    const { room, join, a, b, c, team } = await departed();
    c.c.send("rideRejoin", { team });
    await sleep(50);
    assert.strictEqual(c.got.rideState, undefined, "no place free");
    b.c.send("ridePark");
    await sleep(80);
    assert.strictEqual(last(a.got.rideState).waiting, 1);
    await b.c.leave();
    const again = await join("guest-b2");
    await sleep(50);
    again.c.send("rideRejoin", { team });
    await sleep(80);
    assert.deepStrictEqual([last(a.got.rideState).members, last(a.got.rideState).waiting], [[a.sid, again.sid], 0]);
    assert.strictEqual(room.state.players.get(again.sid)!.team, team);
  });
});
