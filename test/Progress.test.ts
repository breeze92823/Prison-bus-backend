import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { CLOSE_REPLACED } from "../src/constants.js";
import { __setPlayersForTest } from "../src/db.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { fakeBoxity, signedIn } from "./fakeBoxity.js";
import { testServer } from "./server.js";

describe("progress", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  let boxity: ReturnType<typeof fakeBoxity>;
  before(async () => (colyseus = await testServer()));
  before(() => (boxity = fakeBoxity()));
  after(() => boxity.restore());
  beforeEach(async () => await colyseus.cleanup());
  afterEach(() => __setPlayersForTest(null));

  it("sends a saved player their progress and saves what they send back", async () => {
    const fake = fakePlayers([{ _id: "u1", cash: 5000.5, owned: ["pistol"], bag: { water: 2 }, version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, signedIn("u1", { username: "Ann" }));
    let got: any = null;
    c.onMessage("progress", (m: any) => (got = m));
    c.onMessage("leaderboard", () => {});
    fake.release();
    await sleep(150);
    assert.strictEqual(got?.cash, 5000.5);
    assert.deepStrictEqual(got?.owned, ["pistol"]);
    assert.deepStrictEqual(got?.bag, { water: 2 });

    c.send("saveProgress", { cash: 7000, wins: 4, bag: { jerrycan: 1 }, tools: ["wrench"], equipped: { weapon: "pistol" }, hack: 1 });
    await sleep(150);
    const doc = fake.docs.get("u1")! as any;
    assert.strictEqual(doc.cash, 7000);
    assert.strictEqual(doc.wins, 4);
    assert.deepStrictEqual(doc.bag, { jerrycan: 1 }, "the bag is replaced, so used items stay used");
    assert.deepStrictEqual(doc.tools, ["wrench"]);
    assert.deepStrictEqual(doc.equipped, { weapon: "pistol" });
    assert.deepStrictEqual(doc.owned, ["pistol"], "a field the save leaves out is kept");
    assert.strictEqual(doc.username, "Ann");
    assert.ok(!("hack" in doc));
  });

  it("creates a new account's save and never saves a guest", async () => {
    const fake = fakePlayers();
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, signedIn("new1"));
    let none: any = null;
    c.onMessage("noProgress", (m: any) => (none = m));
    c.onMessage("leaderboard", () => {});
    fake.release();
    await sleep(150);
    assert.strictEqual(none?.persisted, true);
    c.send("saveProgress", { cash: 10 });
    await sleep(150);
    assert.strictEqual(fake.docs.get("new1")?.cash, 10);

    const guest = await colyseus.sdk.joinById(room.roomId, { userId: "guest-abc" }); // its answer is immediate: listen at once
    let guestNone: any = null;
    guest.onMessage("noProgress", (m: any) => (guestNone = m));
    guest.onMessage("leaderboard", () => {});
    await sleep(150);
    assert.strictEqual(guestNone?.persisted, false);
    guest.send("saveProgress", { cash: 99 });
    await sleep(150);
    assert.strictEqual(fake.docs.size, 1, "a guest is never written");
    assert.strictEqual(room.state.players.get(guest.sessionId)?.signedIn, false);
  });

  it("says nothing will be stored when there is no database", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.sdk.joinById(room.roomId, signedIn("u7"));
    let none: any = null;
    c.onMessage("noProgress", (m: any) => (none = m));
    c.onMessage("leaderboard", () => {});
    await sleep(150);
    assert.strictEqual(none?.persisted, false);
  });

  it("loads the new identity when a guest signs in mid-session", async () => {
    const fake = fakePlayers([{ _id: "u2", cash: 42, version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId: "guest-x" });
    let got: any = null;
    c.onMessage("noProgress", () => {});
    c.onMessage("leaderboard", () => {});
    c.onMessage("progress", (m: any) => (got = m));
    fake.release();
    await sleep(150);
    c.send("identify", signedIn("u2", { username: "Bea" }));
    await sleep(150);
    assert.strictEqual(got?.cash, 42);
    assert.strictEqual(room.state.players.get(c.sessionId)?.signedIn, true);
  });

  it("evicts the older session when an account joins twice", async () => {
    const fake = fakePlayers();
    __setPlayersForTest(fake);
    fake.release();
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, signedIn("u4"));
    let code = 0;
    a.onMessage("noProgress", () => {});
    a.onMessage("leaderboard", () => {});
    a.onLeave((c: number) => (code = c));
    await sleep(100);
    const b = await colyseus.connectTo(room, signedIn("u4"));
    b.onMessage("noProgress", () => {});
    b.onMessage("leaderboard", () => {});
    await sleep(200);
    assert.strictEqual(code, CLOSE_REPLACED, "the client can tell it was replaced");
    assert.deepStrictEqual([...room.state.players.keys()], [b.sessionId]);
  });

  it("keeps saving off when the save could not be read", async () => {
    const fake = fakePlayers([{ _id: "u3", cash: 1e9, version: 1, updatedAt: new Date() }]);
    (fake as any).findOne = async () => {
      await fake.gate;
      throw new Error("down");
    };
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, signedIn("u3"));
    let failed = false;
    c.onMessage("serverError", () => (failed = true));
    fake.release();
    await sleep(150);
    assert.ok(failed);
    c.send("saveProgress", { cash: 0 });
    await sleep(150);
    assert.strictEqual(fake.docs.get("u3")!.cash, 1e9, "the unread save is never overwritten");
  });
});
