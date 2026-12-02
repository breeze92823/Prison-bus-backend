// What this pod reports to Boxity about its verified players: leaderboard scores and badges every
// few seconds, profile stats once a minute and on shutdown. Everything is worked out from the saved
// fields (read from Mongo on join, then each stored save), never from a message of its own. A
// report that fails is simply sent again with the player's next save.
import { awardBadges, declareBadges, earnedBadges, ownedBadges, reportScores, reportStats, reportingEnabled, type Facts } from "./boxity.js";
import { BADGE_DECLARE_RETRY_MS, REPORT_SCORES_EVERY_MS, REPORT_STATS_EVERY_MS } from "./constants.js";

interface Entry {
  facts: Facts;
  held: Set<string> | null; // badges Boxity says the account has; null = not asked yet
  scores: boolean; // changed since the last report
  stats: boolean;
  badges: boolean;
  here: boolean;
}
const entries = new Map<string, Entry>(); // account id -> entry

const FIELDS = ["cash", "wins", "escapes", "owned", "claimed", "tools"] as const;
function factsOf(source: Record<string, unknown>): Facts {
  return Object.fromEntries(FIELDS.filter((f) => source[f] !== undefined).map((f) => [f, source[f]])) as Facts;
}
const changed = (e: Entry) => (e.scores = e.stats = e.badges = true);

// A player's save has loaded (doc null = a new account).
export function trackPlayer(userId: string, doc: object | null): void {
  if (!reportingEnabled()) return;
  const e: Entry = entries.get(userId) ?? { facts: {}, held: null, scores: false, stats: false, badges: false, here: true };
  e.facts = factsOf((doc ?? {}) as Record<string, unknown>);
  e.here = true;
  changed(e);
  entries.set(userId, e);
  void syncBadges();
}

// A save was stored: the fields it carried replace the old ones.
export function trackSave(userId: string, patch: object): void {
  const e = entries.get(userId);
  if (!e) return;
  Object.assign(e.facts, factsOf(patch as Record<string, unknown>));
  changed(e);
}

// Gone: dropped once what they did last has been reported.
export function untrackPlayer(userId: string): void {
  const e = entries.get(userId);
  if (e) e.here = false;
}

const pick = (flag: "scores" | "stats" | "badges") => {
  const due = [...entries].filter(([, e]) => e[flag]);
  for (const [, e] of due) e[flag] = false;
  return due;
};

// One badge pass at a time, so a badge is never awarded twice by two passes crossing.
let badgeQueue: Promise<void> = Promise.resolve();
function syncBadges(): Promise<void> {
  return (badgeQueue = badgeQueue.then(passBadges).catch((err) => console.warn("[boxity] badge pass failed", err)));
}
async function passBadges(): Promise<void> {
  const due = pick("badges");
  const unasked = due.filter(([, e]) => !e.held).map(([id]) => id);
  for (let i = 0; i < unasked.length; i += 100) {
    const held = await ownedBadges(unasked.slice(i, i + 100));
    for (const [id, keys] of held ?? []) {
      const e = entries.get(id);
      if (e) e.held = new Set(keys);
    }
  }
  const awards = due.flatMap(([userId, e]) => (e.held ? earnedBadges(e.facts).filter((key) => !e.held!.has(key)).map((key) => ({ userId, key })) : []));
  for (let i = 0; i < awards.length; i += 200) {
    const batch = awards.slice(i, i + 200);
    if (await awardBadges(batch)) for (const a of batch) entries.get(a.userId)?.held?.add(a.key);
  }
}

export async function flushScores(): Promise<void> {
  await reportScores(pick("scores").map(([userId, e]) => ({ userId, facts: e.facts })));
  await syncBadges();
}

export async function flushStats(): Promise<void> {
  await reportStats(pick("stats").map(([userId, e]) => ({ userId, facts: e.facts })));
  for (const [id, e] of entries) if (!e.here && !e.scores && !e.stats && !e.badges) entries.delete(id);
}

export async function flushAll(): Promise<void> {
  await flushScores();
  await flushStats();
}

export function startReporting(): void {
  if (!reportingEnabled()) return;
  const declare = async () => {
    if (!(await declareBadges())) setTimeout(declare, BADGE_DECLARE_RETRY_MS).unref();
  };
  void declare();
  setInterval(() => void flushScores(), REPORT_SCORES_EVERY_MS).unref();
  setInterval(() => void flushStats(), REPORT_STATS_EVERY_MS).unref();
}

// Test-only.
export function __resetReportingForTest(): void {
  entries.clear();
  badgeQueue = Promise.resolve();
}
