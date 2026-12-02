import { AVATAR_MAX_LEN, POSE_BOUNDS } from "./constants.js";
import { finite, isId } from "./sanitize.js";
import type { PlayerState } from "./rooms/schema/WorldState.js";

// Presence: what the other clients need to draw a player in the lobby yard (client
// remotePlayers.js). Relayed through the roster as sent, only bounded here -- like the rest of the
// game it is client-authoritative and purely cosmetic.

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

// `pose` { x, y, z, yaw, speed }: feet position in lobby coordinates, facing (rad), speed (m/s).
export function applyPose(p: PlayerState, msg: unknown): void {
  if (!msg || typeof msg !== "object") return;
  const m = msg as Record<string, unknown>;
  const b = POSE_BOUNDS;
  if (finite(m.x)) p.x = clamp(m.x, -b.xyz, b.xyz);
  if (finite(m.y)) p.y = clamp(m.y, -b.xyz, b.xyz);
  if (finite(m.z)) p.z = clamp(m.z, -b.xyz, b.xyz);
  if (finite(m.yaw)) p.yaw = Math.atan2(Math.sin(m.yaw), Math.cos(m.yaw));
  if (finite(m.speed)) p.speed = clamp(m.speed, 0, b.speed);
}

// `status` { onRoad, held }: away from the lobby on a ride (the others don't draw the player), and
// the hotbar item in hand ("" = none).
export function applyStatus(p: PlayerState, msg: unknown): void {
  if (!msg || typeof msg !== "object") return;
  const m = msg as Record<string, unknown>;
  if (typeof m.onRoad === "boolean") p.onRoad = m.onRoad;
  if (m.held === "" || isId(m.held)) p.held = m.held as string;
}

// `setAvatar` { avatar }: the Bloxity look as an opaque JSON string of ids ("" = default), length-capped.
export function applyAvatar(p: PlayerState, msg: unknown): void {
  const a = (msg as { avatar?: unknown })?.avatar;
  if (typeof a === "string" && a.length <= AVATAR_MAX_LEN) p.avatar = a;
}
