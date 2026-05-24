import fs from "fs";
import path from "path";

const MAPPING_PATH = path.join(
  __dirname,
  "public",
  ".well-known",
  "username-appid.json"
);

interface UsernameEntry {
  appId: string;
  pairingUri?: string;
}

interface UsernameMap {
  [username: string]: string | UsernameEntry; // string = backward-compatible appId only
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
  const existing = map[username];
  // Preserve existing pairingUri if present
  if (existing && typeof existing === "object") {
    map[username] = { appId: String(appId), pairingUri: existing.pairingUri };
  } else {
    map[username] = String(appId);
  }
  writeMap(map);
}

export function saveUsernamePairingUri(username: string, pairingUri: string): void {
  const map = readMap();
  const existing = map[username];
  if (existing && typeof existing === "object") {
    map[username] = { ...existing, pairingUri };
  } else {
    map[username] = { appId: existing ? String(existing) : "", pairingUri };
  }
  writeMap(map);
}

export function getAppIdByUsername(username: string): number | undefined {
  const map = readMap();
  const raw = map[username];
  if (raw === undefined) return undefined;
  const id = typeof raw === "object" ? raw.appId : raw;
  const n = Number(id);
  return Number.isNaN(n) ? undefined : n;
}

export function getPairingUriByUsername(username: string): string | undefined {
  const map = readMap();
  const raw = map[username];
  if (raw === undefined) return undefined;
  if (typeof raw === "object") return raw.pairingUri;
  return undefined;
}
