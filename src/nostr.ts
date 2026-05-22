import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";

export interface NostrIdentity {
  privateKey: Uint8Array;
  pubkeyHex: string;
  npub: string;
  nsec: string;
}

function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

export function generateNostrIdentity(): NostrIdentity {
  const privateKey = generateSecretKey();
  const pubkeyHex = getPublicKey(privateKey);
  const npub = nip19.npubEncode(pubkeyHex);
  const nsec = nip19.nsecEncode(privateKey);
  return { privateKey, pubkeyHex, npub, nsec };
}
