import assert from "assert";

import { BAG_COUNT_MAX, CASH_MAX, HUNGER_MAX } from "../src/constants.js";
import { sanitizeProgress } from "../src/sanitize.js";

describe("sanitizeProgress", () => {
  it("rejects non-objects and bounds numbers", () => {
    assert.strictEqual(sanitizeProgress(null), null);
    assert.strictEqual(sanitizeProgress([1]), null);
    const out = sanitizeProgress({ cash: 1e40, wins: -5, escapes: 3.7, hunger: 250, playtime: NaN, lastSeen: 5, hack: "x" })!;
    assert.strictEqual(out.cash, CASH_MAX);
    assert.strictEqual(out.wins, 0);
    assert.strictEqual(out.escapes, 3);
    assert.strictEqual(out.hunger, HUNGER_MAX);
    assert.strictEqual(out.playtime, undefined);
    assert.ok(!("lastSeen" in out), "only the server stamps lastSeen");
    assert.ok(!("hack" in out));
    assert.strictEqual(sanitizeProgress({ cash: 12.34 })!.cash, 12.34, "cents are kept");
  });

  it("keeps well-formed ids, equipped slots and bag stacks", () => {
    const out = sanitizeProgress({
      owned: ["pistol", "bus-red", "pistol", "Bad Id!", 7],
      claimed: ["gold"],
      tools: ["wrench", "axe"],
      equipped: { weapon: "pistol", class: "Bad Id!", vehicle: "bus-red", hat: "x" },
      bag: { water: 2.9, jerrycan: 0, chips: 1e12, "bad id": 1, soda: "x" },
    })!;
    assert.deepStrictEqual(out.owned, ["pistol", "bus-red"]);
    assert.deepStrictEqual(out.claimed, ["gold"]);
    assert.deepStrictEqual(out.tools, ["wrench", "axe"]);
    assert.deepStrictEqual(out.equipped, { weapon: "pistol", vehicle: "bus-red" });
    assert.deepStrictEqual(out.bag, { water: 2, chips: BAG_COUNT_MAX });
  });

  it("leaves out what the save does not carry", () => {
    assert.deepStrictEqual(sanitizeProgress({ owned: "pistol", bag: [], equipped: null }), {});
  });
});
