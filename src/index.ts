import { listen } from "@colyseus/tools";

import app from "./app.config.js";
import { connectDb } from "./db.js";
import { installRoomReporter } from "./legion-room-reporter.js";
import { flushAll, startReporting } from "./reporting.js";

// Player-progress persistence (src/db.ts) connects before the room accepts
// players; connectDb() itself never throws or hangs (degrades to "no persistence").
await connectDb();

// Listens on PORT (or 2567). SIGTERM drains the rooms first (Colyseus), then the last reports go out.
const server = await listen(app);

// Boxity: the cross-pod room list, and scores / stats / badges. No-ops outside Boxity hosting.
installRoomReporter();
startReporting();
server.onShutdown(flushAll);
