import {
  BAG_COUNT_MAX, BAG_KINDS_MAX, CASH_MAX, COUNT_MAX, EQUIP_SLOTS, HUNGER_MAX, ID_PATTERN, IDS_MAX, PLAY_SECONDS_MAX,
} from "./constants.js";
import type { Equipped, PlayerDoc } from "./db.js";

export function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
export function clampNum(v: number, max: number): number {
  return Math.min(max, Math.max(0, v));
}
export function clampInt(v: number, max: number, min = 0): number {
  return Math.min(max, Math.max(min, Math.floor(v)));
}
function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
export const isId = (v: unknown): v is string => typeof v === "string" && ID_PATTERN.test(v);

// Id lists (owned items, claimed rewards, tools): slugs, no duplicates, bounded count.
export function sanitizeIds(raw: unknown, max = IDS_MAX): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter(isId))].slice(0, max);
}

// Bag stacks { id: n }: slug ids, whole counts, empty stacks dropped, bounded kinds.
export function sanitizeBag(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isObject(raw)) return out;
  let kinds = 0;
  for (const [id, n] of Object.entries(raw)) {
    if (kinds >= BAG_KINDS_MAX) break;
    if (!isId(id) || !finite(n)) continue;
    const count = clampInt(n, BAG_COUNT_MAX);
    if (!count) continue;
    out[id] = count;
    kinds++;
  }
  return out;
}

// { weapon, class, vehicle }: each a slug. Ownership is not checked: the client's free starter
// items are not in `owned`.
function sanitizeEquipped(raw: Record<string, unknown>): Equipped {
  const out: Equipped = {};
  for (const slot of EQUIP_SLOTS) if (isId(raw[slot])) out[slot] = raw[slot] as string;
  return out;
}

// The game is client-authoritative -- no server-side gameplay validation. What IS enforced:
// shape and bounds, so a malformed payload can never corrupt this player's own Mongo document.
// A forged number can only ever affect the sender's own save.
export function sanitizeProgress(raw: unknown): Partial<PlayerDoc> | null {
  if (!isObject(raw)) return null;
  const out: Partial<PlayerDoc> = {};

  if (finite(raw.cash)) out.cash = clampNum(raw.cash, CASH_MAX);
  if (finite(raw.wins)) out.wins = clampInt(raw.wins, COUNT_MAX);
  if (finite(raw.escapes)) out.escapes = clampInt(raw.escapes, COUNT_MAX);
  if (finite(raw.hunger)) out.hunger = clampNum(raw.hunger, HUNGER_MAX);
  if (finite(raw.playtime)) out.playtime = clampInt(raw.playtime, PLAY_SECONDS_MAX);

  if (Array.isArray(raw.owned)) out.owned = sanitizeIds(raw.owned);
  if (Array.isArray(raw.claimed)) out.claimed = sanitizeIds(raw.claimed);
  if (Array.isArray(raw.tools)) out.tools = sanitizeIds(raw.tools);
  if (isObject(raw.equipped)) out.equipped = sanitizeEquipped(raw.equipped);
  if (isObject(raw.bag)) out.bag = sanitizeBag(raw.bag);
  return out;
}
