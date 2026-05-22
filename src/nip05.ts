import fs from "fs";
import path from "path";

const NOSTR_JSON_PATH = path.join(__dirname, "..", "public", ".well-known", "nostr.json");

interface NostrJson {
  names: Record<string, string>;
  relays?: Record<string, string[]>;
}

function readNostrJson(): NostrJson {
  try {
    if (fs.existsSync(NOSTR_JSON_PATH)) {
      const raw = fs.readFileSync(NOSTR_JSON_PATH, "utf-8");
      return JSON.parse(raw);
    }
  } catch (e) {
    console.warn("Failed to read nostr.json, starting fresh:", e);
  }
  return { names: {} };
}

function writeNostrJson(data: NostrJson): void {
  const dir = path.dirname(NOSTR_JSON_PATH);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(NOSTR_JSON_PATH, JSON.stringify(data, null, 2) + "\n");
}

export function isUsernameAvailable(username: string): boolean {
  const data = readNostrJson();
  return !data.names[username];
}

export function addNip05Entry(
  username: string,
  pubkeyHex: string,
  healthyRelays: string[]
): void {
  const data = readNostrJson();
  data.names[username] = pubkeyHex;
  if (!data.relays) data.relays = {};
  data.relays[pubkeyHex] = healthyRelays;
  writeNostrJson(data);
}

export function getNip05Address(username: string): string {
  return `${username}@faucet.shopstrhub.store`;
}

export { NOSTR_JSON_PATH };
