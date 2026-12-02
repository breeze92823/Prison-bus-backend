import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import type { WorldRoom } from "../src/rooms/WorldRoom.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { COUNTDOWN_MS, DEPARTED_MS, FULL_COUNTDOWN_MS, PAD_COUNT, SETUP_MS } from "../src/constants.js";
import { sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

// Every message a test client got, by type.
function inbox(client: any) {
  const got: Record<string, any[]> = {};
  for (const type of ["padJoined", "padRefused", "padCancelled", "depart"]) client.onMessage(type, (m: any) => (got[type] ??= []).push(m));
  return got;
}

describe("team pads", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  async function setup() {
    const room = (await colyseus.createRoom<WorldState>("world", {})) as unknown as WorldRoom & { state: WorldState };
    const join = async (id: string, username = id) => {
      const c = await colyseus.connectTo(room as any, { userId: id, username });
      return { c, got: inbox(c) };
    };
    return { room, join };
  }

  it("has every pad open", async () => {
    const { room } = await setup();
    assert.strictEqual(room.state.pads.length, PAD_COUNT);
    room.state.pads.forEach((b) => assert.strictEqual(b.phase, "open"));
  });

  it("makes the first player host and lets others join only once the team is created", async () => {
    const { room, join } = await setup();
    const a = await join("guest-a", "Ann");
    const b = await join("guest-b", "Bo");
    const c = await join("guest-c", "Cy");
    await sleep(50);
    a.c.send("enterPad", { pad: 2 });
    await sleep(50);
    assert.deepStrictEqual(a.got.padJoined, [{ pad: 2, host: true }]);
    const pad = room.state.pads[2];
    assert.deepStrictEqual([pad.phase, pad.hostName, pad.count], ["setup", "Ann", 1]);

    b.c.send("enterPad", { pad: 2 });
    await sleep(50);
    assert.deepStrictEqual(b.got.padRefused, [{ pad: 2, reason: "setup" }], "nobody joins while the host sets up");

    a.c.send("createLobby", { max: 2, mode: "hardcore", friendsOnly: false });
    await sleep(50);
    assert.deepStrictEqual([pad.phase, pad.max, pad.mode], ["count", 2, "hardcore"]);
    const before = pad.departAt;

    b.c.send("enterPad", { pad: 2 });
    await sleep(50);
    assert.deepStrictEqual(b.got.padJoined, [{ pad: 2, host: false }]);
    assert.strictEqual(pad.count, 2);
    assert.ok(pad.departAt <= Date.now() + FULL_COUNTDOWN_MS && pad.departAt <= before, "a full team leaves sooner");
    assert.strictEqual(room.state.players.get(b.c.sessionId)!.pad, 2);

    c.c.send("enterPad", { pad: 2 });
    await sleep(50);
    assert.deepStrictEqual(c.got.padRefused, [{ pad: 2, reason: "full" }]);
  });

  it("passes the team on when the host steps off, and frees the pad when everyone has", async () => {
    const { room, join } = await setup();
    const a = await join("guest-a", "Ann");
    const b = await join("guest-b", "Bo");
    await sleep(50);
    a.c.send("enterPad", { pad: 0 });
    await sleep(50);
    a.c.send("createLobby", { max: 4, mode: "normal" });
    await sleep(50);
    b.c.send("enterPad", { pad: 0 });
    await sleep(50);
    a.c.send("leavePad");
    await sleep(50);
    const pad = room.state.pads[0];
    assert.deepStrictEqual([pad.phase, pad.count, pad.host, pad.hostName], ["count", 1, b.c.sessionId, "Bo"]);
    b.c.send("leavePad");
    await sleep(50);
    assert.deepStrictEqual([pad.phase, pad.count], ["open", 0]);
  });

  it("frees a pad whose host closes the panel, steps off during setup or waits too long", async () => {
    const { room, join } = await setup();
    const a = await join("guest-a");
    await sleep(50);
    a.c.send("enterPad", { pad: 1 });
    await sleep(50);
    a.c.send("cancelLobby");
    await sleep(50);
    assert.strictEqual(room.state.pads[1].phase, "open");
    assert.deepStrictEqual(a.got.padCancelled, [{ pad: 1, reason: "cancelled" }]);

    a.c.send("enterPad", { pad: 1 });
    await sleep(50);
    a.c.send("leavePad");
    await sleep(50);
    assert.strictEqual(room.state.pads[1].phase, "open");

    a.c.send("enterPad", { pad: 1 });
    await sleep(50);
    room.pads.tick(Date.now() + SETUP_MS + 1);
    await sleep(50);
    assert.strictEqual(room.state.pads[1].phase, "open");
    assert.deepStrictEqual(a.got.padCancelled?.at(-1), { pad: 1, reason: "timeout" });
  });

  it("only lets the host's friends into a Friends Only team", async () => {
    const { room, join } = await setup();
    const a = await join("dev-host");
    const friend = await join("dev-friend");
    const stranger = await join("dev-stranger");
    await sleep(100);
    a.c.send("enterPad", { pad: 3 });
    await sleep(50);
    a.c.send("createLobby", { max: 4, mode: "normal", friendsOnly: true, friends: ["dev-friend"] });
    await sleep(50);
    stranger.c.send("enterPad", { pad: 3 });
    friend.c.send("enterPad", { pad: 3 });
    await sleep(50);
    assert.deepStrictEqual(stranger.got.padRefused, [{ pad: 3, reason: "friends" }]);
    assert.deepStrictEqual(friend.got.padJoined, [{ pad: 3, host: false }]);
    assert.strictEqual(room.state.pads[3].count, 2);
  });

  it("sends the whole team off together, then brings a new bus", async () => {
    const { room, join } = await setup();
    const a = await join("guest-a", "Ann");
    const b = await join("guest-b", "Bo");
    await sleep(50);
    a.c.send("enterPad", { pad: 4 });
    await sleep(50);
    a.c.send("createLobby", { max: 4, mode: "quick" });
    await sleep(50);
    b.c.send("enterPad", { pad: 4 });
    await sleep(50);
    const now = Date.now() + COUNTDOWN_MS + 1;
    room.pads.tick(now);
    await sleep(50);
    const da = a.got.depart?.[0];
    assert.ok(da, "the host departs");
    assert.deepStrictEqual(b.got.depart?.[0], da, "the same team for everyone");
    assert.deepStrictEqual([da.pad, da.mode, da.members], [4, "quick", ["Ann", "Bo"]]);
    const pa = room.state.players.get(a.c.sessionId)!;
    assert.deepStrictEqual([pa.pad, pa.team], [-1, da.team]);
    assert.strictEqual(room.state.pads[4].phase, "departed");

    // Nobody steps onto the empty bay.
    b.c.send("enterPad", { pad: 4 });
    await sleep(50);
    assert.deepStrictEqual(b.got.padRefused, [{ pad: 4, reason: "departed" }]);

    room.pads.tick(now + DEPARTED_MS + 1);
    assert.strictEqual(room.state.pads[4].phase, "open");

    // Back from the ride: the team is over.
    a.c.send("status", { onRoad: true });
    await sleep(30);
    a.c.send("status", { onRoad: false });
    await sleep(50);
    assert.strictEqual(pa.team, "");
  });

  it("takes a player who goes on a ride out of their team", async () => {
    const { room, join } = await setup();
    const a = await join("guest-a");
    const b = await join("guest-b");
    await sleep(50);
    a.c.send("enterPad", { pad: 0 });
    await sleep(50);
    a.c.send("createLobby", { max: 4 });
    await sleep(50);
    b.c.send("enterPad", { pad: 0 });
    await sleep(50);
    b.c.send("status", { onRoad: true });
    await sleep(50);
    assert.strictEqual(room.state.pads[0].count, 1);
    b.c.send("enterPad", { pad: 0 });
    await sleep(50);
    assert.deepStrictEqual(b.got.padRefused, [{ pad: 0, reason: "busy" }]);
  });

  it("frees a dropped player's place at once", async () => {
    const { room, join } = await setup();
    const a = await join("guest-a");
    const b = await join("guest-b");
    await sleep(50);
    a.c.send("enterPad", { pad: 1 });
    await sleep(50);
    a.c.send("createLobby", { max: 4 });
    await sleep(50);
    b.c.send("enterPad", { pad: 1 });
    await sleep(50);
    await b.c.leave();
    await sleep(100);
    assert.strictEqual(room.state.pads[1].count, 1);
  });
});
