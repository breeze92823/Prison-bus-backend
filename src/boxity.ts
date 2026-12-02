// Server side of the Boxity platform APIs (docs.bloxity.io): who a player really is, rewarded-ad
// tokens, and the reports (leaderboards, profile stats, Game Ribbons). Hosting injects the BLOXITY_*
// variables; without them the reports are no-ops. Nothing here throws into the room.
import { BOXITY_USER_PREFIX, GAME_SLUG, REPORT_BATCH } from "./constants.js";
import type { PlayerDoc } from "./db.js";

const apiUrl = () => (process.env.BLOXITY_API_URL || "https://api.bloxity.io").replace(/\/$/, "");
const gameId = () => process.env.BLOXITY_GAME_ID || "";
const reportToken = () => process.env.BLOXITY_REPORT_TOKEN || "";
export const gameSlug = () => process.env.BLOXITY_GAME_SLUG || GAME_SLUG;
export const reportingEnabled = () => !!gameId() && !!reportToken();

const TIMEOUT_MS = 8000;

// Throws when Boxity can't be reached.
async function post(path: string, body: unknown, bearer = ""): Promise<{ status: number; json: any }> {
  const res = await fetch(`${apiUrl()}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const json = await res.json().catch((): any => null);
  return { status: res.status, json };
}

// --- Identity ---------------------------------------------------------------
export interface Verdict {
  ok: boolean;
  userId?: string; // set when ok
  username?: string;
  unreachable?: boolean;
}

// The account behind a client's game token, as Boxity says: the only user id the server believes.
// unreachable: no answer, so nothing is known (the player plays as a guest and nothing is written).
export async function verifyToken(token: string): Promise<Verdict> {
  if (!token || token.length > 4096) return { ok: false, unreachable: false };
  try {
    const { status, json } = await post("/v1/auth/game-token/verify", { gameSlug: gameSlug() }, token);
    if (status >= 500 || status === 429) throw new Error(`HTTP ${status}`);
    const user = json?.user;
    if (!json?.valid || typeof user?._id !== "string" || !user._id) return { ok: false, unreachable: false };
    return { ok: true, userId: user._id.slice(0, 128), username: String(user.displayName || user.username || "") };
  } catch (err) {
    console.warn("[boxity] token verify unreachable:", (err as Error).message);
    return { ok: false, unreachable: true };
  }
}

// --- Rewarded ads ---------------------------------------------------------------
// A rewarded-ad token is single use. userId: the account it was watched by (null for a guest).
export async function verifyAdReward(rewardToken: unknown): Promise<{ valid: boolean; userId: string | null }> {
  const refused: { valid: boolean; userId: string } = { valid: false, userId: null };
  if (typeof rewardToken !== "string" || !rewardToken || rewardToken.length > 2048) return refused;
  try {
    const { json } = await post("/v1/ads/reward/verify", { gameSlug: gameSlug(), rewardToken });
    if (json?.valid !== true) {
      console.log("[boxity] ad reward refused:", json?.reason ?? "unknown");
      return refused;
    }
    return { valid: true, userId: typeof json.userId === "string" ? json.userId : null };
  } catch (err) {
    console.warn("[boxity] ad verify unreachable:", (err as Error).message);
    return refused;
  }
}

// --- Reports (BLOXITY_GAME_ID + BLOXITY_REPORT_TOKEN) -----------------------------
// The answer's JSON, or null (not configured, refused, unreachable).
async function report(path: (game: string) => string, body: unknown): Promise<any> {
  if (!reportingEnabled()) return null;
  const url = path(encodeURIComponent(gameId()));
  try {
    const { status, json } = await post(url, body, reportToken());
    if (status >= 400) {
      console.warn(`[boxity] ${url} -> ${status}`, JSON.stringify(json)?.slice(0, 200));
      return null;
    }
    return json ?? {};
  } catch (err) {
    console.warn(`[boxity] ${url} failed:`, (err as Error).message);
    return null;
  }
}

const batches = <T>(rows: T[]) => Array.from({ length: Math.ceil(rows.length / REPORT_BATCH) }, (_, i) => rows.slice(i * REPORT_BATCH, (i + 1) * REPORT_BATCH));

// What the reports are worked out from: the saved fields, as the server holds them.
export type Facts = Pick<PlayerDoc, "cash" | "wins" | "escapes" | "owned" | "claimed" | "tools">;
export interface Player {
  userId: string;
  facts: Facts;
}

const num = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(v, max) : 0);

// --- Leaderboards (the client declares the same ids: config.js LEADERBOARDS) ---
export const BOARDS = [
  { id: "wins", label: "Wins", order: "desc", mode: "best", format: "number", reset: "none" },
  { id: "escapes", label: "Escapes", order: "desc", mode: "best", format: "number", reset: "none" },
] as const;

export async function reportScores(players: Player[]): Promise<void> {
  const scores = players.flatMap(({ userId, facts }) =>
    BOARDS.map((b) => ({ board: b.id, userId: BOXITY_USER_PREFIX + userId, score: num(facts[b.id], 1e9) })).filter((s) => s.score > 0),
  );
  for (const batch of batches(scores)) {
    const json = await report((game) => `/v1/leaderboards/hosted/${game}/report`, { boards: BOARDS, scores: batch });
    if (json?.dropped && Object.keys(json.dropped).length) console.log("[boxity] scores dropped", JSON.stringify(json.dropped));
  }
}

// --- Stats (the player's profile, "Only in this game") ---
export const STAT_DEFS = [
  { key: "wins", label: "Wins", type: "number", sortOrder: 1 },
  { key: "escapes", label: "Escapes", type: "number", sortOrder: 2 },
  { key: "cash", label: "Cash", type: "currency", sortOrder: 3 },
] as const;
const STAT_MAX = { number: 1e9, currency: 1e12 };

export async function reportStats(players: Player[]): Promise<void> {
  const rows = players.map(({ userId, facts }) => ({
    userId: BOXITY_USER_PREFIX + userId,
    values: Object.fromEntries(STAT_DEFS.map((d) => [d.key, num(facts[d.key], STAT_MAX[d.type])])),
  }));
  for (const batch of batches(rows)) {
    const json = await report((game) => `/v1/games/${game}/stats`, { definitions: STAT_DEFS, players: batch });
    if (json) console.log("[boxity] stats", JSON.stringify(json).slice(0, 300));
  }
}

// --- Game Ribbons (badges) ---
const has = (list: string[] | undefined, ids: string[]) => ids.every((id) => list?.includes(id));

interface Badge {
  key: string;
  name: string;
  description: string;
  icon: string; // an emoji is allowed
  rarity: "common" | "uncommon" | "rare" | "epic" | "legendary";
  earned: (f: Facts) => boolean;
}
export const BADGES: Badge[] = [
  { key: "welcome", name: "New Recruit", description: "Report for duty at Prison Bus.", icon: "🚌", rarity: "common", earned: () => true },
  { key: "first_escape", name: "Out of the Yard", description: "Ride your first bus out of the yard.", icon: "🚧", rarity: "common", earned: (f) => (f.escapes ?? 0) >= 1 },
  { key: "toolbox", name: "Handy", description: "Pick up the wrench, welder, shovel and axe.", icon: "🧰", rarity: "uncommon", earned: (f) => has(f.tools, ["wrench", "welder", "shovel", "axe"]) },
  { key: "escapes_10", name: "Regular Route", description: "Ride out of the yard 10 times.", icon: "🛣️", rarity: "uncommon", earned: (f) => (f.escapes ?? 0) >= 10 },
  { key: "gold", name: "Golden Ride", description: "Claim the Gold Bus Skin.", icon: "🥇", rarity: "uncommon", earned: (f) => has(f.claimed, ["gold"]) },
  { key: "high_roller", name: "High Roller", description: "Hold $10,000 in Cash.", icon: "💰", rarity: "rare", earned: (f) => (f.cash ?? 0) >= 10_000 },
  { key: "wins_25", name: "Road Veteran", description: "Reach 25 Wins.", icon: "🏆", rarity: "rare", earned: (f) => (f.wins ?? 0) >= 25 },
  { key: "armory", name: "Full Armory", description: "Own every gun in the armory.", icon: "🔫", rarity: "epic", earned: (f) => has(f.owned, ["pistol", "shotgun", "smg", "rifle", "sniper"]) },
  { key: "warden", name: "The Warden", description: "Own the Spiked Warden bus.", icon: "⛓️", rarity: "epic", earned: (f) => has(f.owned, ["bus-armored"]) },
  { key: "escapes_50", name: "Iron Driver", description: "Ride out of the yard 50 times.", icon: "👑", rarity: "legendary", earned: (f) => (f.escapes ?? 0) >= 50 },
];
export const earnedBadges = (f: Facts) => BADGES.filter((b) => b.earned(f)).map((b) => b.key);

const slugField = () => (process.env.BLOXITY_GAME_SLUG ? { gameSlug: process.env.BLOXITY_GAME_SLUG } : {});

// The full list: a badge left out can no longer be earned. The caller retries.
export async function declareBadges(): Promise<boolean> {
  const badges = BADGES.map(({ earned: _, ...badge }) => badge);
  return !!(await report((game) => `/v1/game-badges/hosted/${game}/declare`, { ...slugField(), badges }));
}

// What each account already holds (asking also counts the player in Boxity's rarity share). Null if
// it couldn't be asked.
export async function ownedBadges(userIds: string[]): Promise<Map<string, string[]> | null> {
  const json = await report((game) => `/v1/game-badges/hosted/${game}/owned`, { ...slugField(), userIds: userIds.map((id) => BOXITY_USER_PREFIX + id) });
  if (!json) return null;
  return new Map(userIds.map((id) => [id, json.owned?.[BOXITY_USER_PREFIX + id] ?? []]));
}

export async function awardBadges(awards: { userId: string; key: string }[]): Promise<boolean> {
  const rows = awards.map((a) => ({ userId: BOXITY_USER_PREFIX + a.userId, key: a.key }));
  return !!(await report((game) => `/v1/game-badges/hosted/${game}/award`, { ...slugField(), awards: rows }));
}
