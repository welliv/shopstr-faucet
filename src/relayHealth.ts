export const DEFAULT_RELAYS = [
  "wss://relay.damus.io",
  "wss://nos.lol",
  "wss://relay.nostr.band",
  "wss://nostr.wine",
  "wss://relay.primal.net",
  "wss://nostr.fmt.wiz.biz",
];

export interface RelayHealthResult {
  url: string;
  status: "healthy" | "unhealthy";
  latency: number | null;
}

function connectWithTimeout(
  url: string,
  timeoutMs: number = 5000
): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const start = Date.now();
    let settled = false;

    const cleanup = () => {
      settled = true;
      try {
        ws.close();
      } catch {
        // ignore
      }
    };

    const timer = setTimeout(() => {
      if (!settled) {
        cleanup();
        reject(new Error("timeout"));
      }
    }, timeoutMs);

    ws.onopen = () => {
      if (!settled) {
        cleanup();
        clearTimeout(timer);
        resolve(Date.now() - start);
      }
    };

    ws.onerror = () => {
      if (!settled) {
        cleanup();
        clearTimeout(timer);
        reject(new Error("connection error"));
      }
    };
  });
}

export async function checkRelayHealth(
  relays: string[] = DEFAULT_RELAYS
): Promise<RelayHealthResult[]> {
  const results: RelayHealthResult[] = [];

  for (const url of relays) {
    try {
      const latency = await connectWithTimeout(url, 5000);
      results.push({ url, status: "healthy", latency });
    } catch {
      results.push({ url, status: "unhealthy", latency: null });
    }
  }

  return results;
}
