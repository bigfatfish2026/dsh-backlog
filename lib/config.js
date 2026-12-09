import { homedir } from "node:os";
import { join } from "node:path";
// src/config.ts
const DEFAULT_DB_PATH = join(homedir(), ".dsh", "backlog", "backlog.db");
export { DEFAULT_DB_PATH };
