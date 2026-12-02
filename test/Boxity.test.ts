import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest } from "../src/db.js";
import { BADGES } from "../src/boxity.js";
import { __resetReportingForTest, flushAll } from "../src/reporting.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { fakeBoxity, signedIn } from "./fakeBoxity.js";
import { testServer } from "./server.js";

// Records the room's answers to one client.
function listen(client: any) {
  const got: Record<string, any[]> = {};
  for (const type of ["progress", "noProgress", "serverError", "adResult", "leaderboard"]) {
    got[type] = [];
    client.onMessage(type, (m: unknown) => got[type].push(m));
  }
  return got;
}

describe("boxity", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  let boxity: ReturnType<typeof fakeBoxity>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => {
    await colyseus.cleanup();
    __resetReportingForTest();
    boxity = fakeBoxity({ names: { v1: "Verified Vee" }, held: { legion_v1: ["welcome"] } });
  });
  afterEach(() => {
    boxity.restore();
    __setPlayersForTest(null);
    delete process.env.BLOXITY_GAME_ID;
    delete process.env.BLOXITY_REPORT_TOKEN;
  });

  async function join(options: Record<string, unknown>, docs: any[] = []) {
    const fake = fakePlayers(docs);
    fake.release();
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const client = await colyseus.sdk.joinById(room.roomId, options);
    const got = listen(client);
    await sleep(150);
    return { fake, room, client, got, me: () => room.state.players.get(client.sessionId)! };
  }

  it("believes only the account the token verifies as", async () => {
    const t = await join({ userId: "victim", token: "tok:v1", username: "Liar" }, [
      { _id: "victim", cash: 1e6, version: 1, updatedAt: new Date() },
      { _id: "v1", cash: 7, version: 1, updatedAt: new Date() },
    ]);
    assert.strictEqual(t.got.progress[0]?.cash, 7);
    assert.deepStrictEqual([t.me().accountId, t.me().username, t.me().signedIn], ["v1", "Verified Vee", true]);
    const verify = boxity.of("/game-token/verify")[0];
    assert.deepStrictEqual([verify.bearer, verify.body], ["tok:v1", { gameSlug: "prison-bus" }]);
  });

  it("makes a guest of a refused token or a bare id", async () => {
    for (const options of [{ userId: "victim", token: "forged" }, { userId: "victim" }]) {
      const t = await join(options, [{ _id: "victim", cash: 1e6, version: 1, updatedAt: new Date() }]);
      assert.deepStrictEqual([t.got.progress.length, t.got.noProgress[0]?.persisted, t.me().signedIn], [0, false, false]);
      t.client.send("saveProgress", { cash: 0 });
      await sleep(100);
      assert.strictEqual(t.fake.docs.get("victim")!.cash, 1e6);
    }
  });

  it("promises nothing when Boxity can't be reached", async () => {
    const t = await join({ token: "down" });
    assert.deepStrictEqual([t.got.serverError.length, t.me().signedIn], [1, false]);
  });

  it("accepts the dev client's id only outside Boxity", async () => {
    assert.strictEqual((await join({ userId: "dev-abc" })).me().accountId, "dev-abc");
    process.env.BLOXITY_GAME_ID = "prison-bus";
    assert.strictEqual((await join({ userId: "dev-abc" })).me().accountId, "");
  });

  it("relays emotes", async () => {
    const t = await join({});
    t.client.send("emote", { id: "wave" });
    t.client.send("emote", { id: "wave" });
    t.client.send("emote", { id: "no spaces!" });
    await sleep(100);
    assert.deepStrictEqual([t.me().emote, t.me().emoteSeq], ["wave", 2]);
    t.client.send("emote", { id: "" });
    await sleep(100);
    assert.strictEqual(t.me().emote, "");
  });

  it("accepts a rewarded ad once, and only for the account that watched it", async () => {
    const t = await join(signedIn("v2"));
    const claim = async (rewardToken: string, nonce: number) => {
      t.client.send("adReward", { rewardToken, placement: "skip-bill", nonce });
      await sleep(100);
      return t.got.adResult.find((r) => r.nonce === nonce)?.ok;
    };
    assert.strictEqual(await claim("ad:v2", 1), true);
    assert.strictEqual(await claim("ad:v2", 2), false, "single use");
    assert.strictEqual(await claim("ad:someone-else", 3), false);
    assert.strictEqual(await claim("junk", 4), false);
  });

  it("reports scores, stats and new badges from the saved progress", async () => {
    process.env.BLOXITY_GAME_ID = "prison-bus";
    process.env.BLOXITY_REPORT_TOKEN = "report-secret";
    const t = await join(signedIn("v1"), [{ _id: "v1", cash: 50, wins: 3, escapes: 1, version: 1, updatedAt: new Date() }]);
    assert.deepStrictEqual(boxity.of("/owned")[0].body.userIds, ["legion_v1"]);
    assert.deepStrictEqual(boxity.of("/award")[0].body.awards, [{ userId: "legion_v1", key: "first_escape" }], "welcome is already held");

    t.client.send("saveProgress", { cash: 20000, wins: 4 });
    await sleep(150);
    await flushAll();
    const scores = boxity.of("/report")[0];
    assert.strictEqual(scores.bearer, "report-secret");
    assert.deepStrictEqual(scores.body.scores, [
      { board: "wins", userId: "legion_v1", score: 4 },
      { board: "escapes", userId: "legion_v1", score: 1 },
    ]);
    assert.deepStrictEqual(boxity.of("/stats")[0].body.players, [{ userId: "legion_v1", values: { wins: 4, escapes: 1, cash: 20000 } }]);
    assert.deepStrictEqual(boxity.of("/award").at(-1)!.body.awards, [{ userId: "legion_v1", key: "high_roller" }]);
    assert.strictEqual(new Set(BADGES.map((b) => b.key)).size, BADGES.length);
  });
});
