import fs from "fs";
import path from "path";

const MAPPING_PATH = path.join(
  __dirname,
  "public",
  ".well-known",
  "username-appid.json"
);

interface UsernameMap {
  [username: string]: string; // username -> appId
}

function readMap(): UsernameMap {
  try {
    if (fs.existsSync(MAPPING_PATH)) {
      return JSON.parse(fs.readFileSync(MAPPING_PATH, "utf-8"));
    }
  } catch {
    // ignore
  }
  return {};
}

function writeMap(data: UsernameMap): void {
  const dir = path.dirname(MAPPING_PATH);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(MAPPING_PATH, JSON.stringify(data, null, 2) + "\n");
}

export function saveUsernameAppId(username: string, appId: number): void {
  const map = readMap();
  map[username] = String(appId); // stored as string for JSON compatibility
  writeMap(map);
}

export function getAppIdByUsername(username: string): number | undefined {
  const map = readMap();
  const raw = map[username];
  if (raw === undefined) return undefined;
  const n = Number(raw);
  return Number.isNaN(n) ? undefined : n;
}
