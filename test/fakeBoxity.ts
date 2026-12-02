// A stand-in for api.bloxity.io: global fetch is wrapped, so only calls to the fake host are
// answered here. Game token "tok:<id>" is account <id>, "down" can't be reached, anything else is
// refused; reward token "ad:<id>" was watched by <id> ("ad:" = by a guest).
const API = "https://boxity.test";

export const signedIn = (id: string, extra: Record<string, unknown> = {}) => ({ userId: id, token: `tok:${id}`, ...extra });

export interface Call {
  path: string;
  body: any;
  bearer: string;
}

export function fakeBoxity({ names = {}, held = {} }: { names?: Record<string, string>; held?: Record<string, string[]> } = {}) {
  const realFetch = globalThis.fetch;
  const before = process.env.BLOXITY_API_URL;
  process.env.BLOXITY_API_URL = API;
  const calls: Call[] = [];
  const spent = new Set<string>();

  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = String(input?.url ?? input);
    if (!url.startsWith(API)) return realFetch(input, init);
    const path = url.slice(API.length);
    const body = JSON.parse(String(init?.body ?? "null"));
    const bearer = String((init?.headers as Record<string, string>)?.Authorization ?? "").replace("Bearer ", "");
    calls.push({ path, body, bearer });
    const answer = (json: unknown) => new Response(JSON.stringify(json), { status: 200 });

    if (path === "/v1/auth/game-token/verify") {
      if (bearer === "down") throw new Error("unreachable");
      const id = bearer.startsWith("tok:") ? bearer.slice(4) : "";
      return answer(id ? { valid: true, user: { _id: id, displayName: names[id] ?? "" } } : { valid: false });
    }
    if (path === "/v1/ads/reward/verify") {
      const token: string = body.rewardToken;
      if (!token.startsWith("ad:") || spent.has(token)) return answer({ valid: false, reason: "used" });
      spent.add(token);
      return answer({ valid: true, userId: token.slice(3) || null });
    }
    if (path.endsWith("/owned")) return answer({ owned: Object.fromEntries(body.userIds.map((u: string) => [u, held[u] ?? []])) });
    return answer({ accepted: 1 });
  }) as typeof fetch;

  return {
    calls,
    of: (suffix: string) => calls.filter((c) => c.path.endsWith(suffix)),
    restore() {
      globalThis.fetch = realFetch;
      if (before === undefined) delete process.env.BLOXITY_API_URL;
      else process.env.BLOXITY_API_URL = before;
    },
  };
}
