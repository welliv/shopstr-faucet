import "dotenv/config";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import fastifyBody from "@fastify/formbody";
import fastifyCors from "@fastify/cors";
import fs from "fs";
import path from "path";
import { generateNostrIdentity } from "./nostr.js";
import {
  isUsernameAvailable,
  addNip05Entry,
  getNip05Address,
  NOSTR_JSON_PATH,
} from "./nip05.js";
import { checkRelayHealth, DEFAULT_RELAYS } from "./relayHealth.js";
import { saveUsernameAppId, getAppIdByUsername, saveUsernamePairingUri, getPairingUriByUsername } from "./mapping.js";

const APP_NAME_PREFIX = "nwc";

// Store connection secrets for wallets (username → pairingUri with connection secret)
// Used for LNURL-verify: looking up invoice status via NWC without client wallet access
const usernameConnectionSecret = new Map<string, string>();

// Persistent NWC clients per wallet (username → NWCClient)
// Used for LNURL-verify: reusing the same session that created the invoice
const persistentNwcClients = new Map<string, import("@getalby/sdk").NWCClient>();

function removeTrailingSlash(url: string): string {
  return url.replace(/\/$/, "");
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function getHeaders() {
  return {
    Authorization: `Bearer ${process.env.AUTH_TOKEN}`,
    "AlbyHub-Name": process.env.ALBY_HUB_NAME || "",
    "AlbyHub-Region": process.env.ALBY_HUB_REGION || "",
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

function getAlbyHubUrl() {
  const albyHubUrl = process.env.ALBY_HUB_URL;
  if (!albyHubUrl) {
    throw new Error("No ALBY_HUB_URL set");
  }
  return removeTrailingSlash(albyHubUrl);
}

async function createApp(nameOverride?: string) {
  const newAppResponse = await fetch(new URL("/api/apps", getAlbyHubUrl()), {
    method: "POST",
    body: JSON.stringify({
      name: nameOverride || APP_NAME_PREFIX + Date.now(),
      pubkey: "",
      budgetRenewal: "monthly",
      maxAmount: 0,
      scopes: [
        "get_info",
        "pay_invoice",
        "get_balance",
        "make_invoice",
        "lookup_invoice",
        "list_transactions",
        "notifications",
      ],
      returnTo: "",
      isolated: true,
      metadata: {
        app_store_app_id: "uncle-jim",
      },
    }),
    headers: getHeaders(),
  });

  if (!newAppResponse.ok) {
    throw new Error("Failed to create app: " + (await newAppResponse.text()));
  }

  const newApp = (await newAppResponse.json()) as {
    pairingUri: string;
    id: number;
    name: string;
    appPubkey?: string;
  };

  if (!newApp.pairingUri) {
    throw new Error("No pairing URI in create app response");
  }

  return newApp;
}

async function transferToApp(appId: number | string, amountSat: number): Promise<void> {
  const transferResponse = await fetch(
    new URL("/api/transfers", getAlbyHubUrl()),
    {
      method: "POST",
      headers: getHeaders(),
      body: JSON.stringify({
        toAppId: appId,
        amountSat,
      }),
    },
  );

  if (!transferResponse.ok) {
    throw new Error("Failed to transfer: " + (await transferResponse.text()));
  }
}

async function deleteApp(appPubkey: string): Promise<void> {
  const response = await fetch(
    new URL(`/api/apps/${appPubkey}`, getAlbyHubUrl()),
    {
      method: "DELETE",
      headers: getHeaders(),
    },
  );

  if (!response.ok) {
    throw new Error("Failed to delete app: " + (await response.text()));
  }
}

async function cleanupUnusedApps(): Promise<void> {
  const pageSize = 100;
  let offset = 0;
  let pageLength = pageSize;
  let numScanned = 0;
  let numDeletedApps = 0;
  let numFailedDeletes = 0;

  console.log("Starting unused apps cleanup...");

  while (pageLength === pageSize) {
    const url = new URL("/api/apps", getAlbyHubUrl());
    url.searchParams.set("limit", String(pageSize));
    url.searchParams.set("offset", String(offset));
    url.searchParams.set("filters", JSON.stringify({ unused: true }));

    const response = await fetch(url, { headers: getHeaders() });
    if (!response.ok) {
      throw new Error("Failed to list unused apps: " + (await response.text()));
    }

    const { apps } = (await response.json()) as {
      apps: { appPubkey: string; name: string; createdAt: string }[];
    };

    for (const app of apps) {
      ++numScanned;
      if (
        Date.now() - new Date(app.createdAt).getTime() <
        24 * 60 * 60 * 1000
      ) {
        console.log(
          `Skipping unused app created in last 24h: ${app.name} (${app.appPubkey}) createdAt=${app.createdAt}`,
        );
        continue;
      }
      if (!app.name.startsWith(APP_NAME_PREFIX)) {
        console.log(`Skipping non-faucet app: ${app.name} (${app.appPubkey})`);
        continue;
      }

      console.log(
        `Deleting unused app: ${app.name} (${app.appPubkey}) createdAt=${app.createdAt}`,
      );
      try {
        await deleteApp(app.appPubkey);
        ++numDeletedApps;
      } catch (err) {
        ++numFailedDeletes;
        console.error(
          `Failed to delete unused app ${app.name} (${app.appPubkey}):`,
          err,
        );
      }
      // Don't abuse the delete endpoint
      await sleep(1);
    }

    pageLength = apps.length;
    offset += pageSize;
    await sleep(1000);
  }

  console.log(
    `Unused apps cleanup done. Scanned ${numScanned} apps, deleted ${numDeletedApps}, failed ${numFailedDeletes}.`,
  );
}

async function createLightningAddress(
  appId: number | string,
  address: string,
): Promise<void> {
  console.log("Creating lightning address", address, appId);
  const response = await fetch(
    new URL("/api/lightning-addresses", getAlbyHubUrl()),
    {
      method: "POST",
      headers: getHeaders(),
      body: JSON.stringify({
        address,
        appId,
      }),
    },
  );

  if (!response.ok) {
    throw new Error(
      "Failed to create lightning address: " + (await response.text()),
    );
  }
}

let appCreationQueue = Promise.resolve<void>(undefined);

const fastify = Fastify({ logger: true });

// Register static file serving for the HTML page
fastify.register(fastifyStatic, {
  root: path.join(__dirname),
  prefix: "/",
});

// Serve .well-known/nostr.json for NIP-05 verification
fastify.get("/.well-known/nostr.json", async (request, reply) => {
  const name = (request.query as { name?: string }).name;
  try {
    const data = JSON.parse(fs.readFileSync(NOSTR_JSON_PATH, "utf-8"));
    if (name && data.names[name]) {
      return reply.send({ names: { [name]: data.names[name] } });
    }
    return reply.send(data);
  } catch {
    return reply.send({ names: {} });
  }
});

fastify.register(fastifyBody);
fastify.register(fastifyCors, {
  origin: "*",
});

fastify.get("/health", async (request, reply) => {
  return reply.send({ status: "ok", uptime: process.uptime() });
});

fastify.get("/", async (request, reply) => {
  reply.header("Cache-Control", "no-cache, no-store, must-revalidate");
  reply.header("Pragma", "no-cache");
  reply.header("Expires", "0");
  const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf-8");
  return reply.type("text/html").send(html);
});

fastify.post("/", async (request, reply) => {
  const query = request.query as { balance?: string; username?: string } | undefined;
  const body = request.body as { balance?: string; username?: string } | undefined;
  const balance = body?.balance
    ? parseInt(body.balance, 10)
    : query?.balance
      ? parseInt(query.balance, 10)
      : undefined;
  const desiredUsername = body?.username?.toLowerCase().trim()
    || query?.username?.toLowerCase().trim()
    || undefined;

  // Validate custom username if provided
  if (desiredUsername !== undefined) {
    if (desiredUsername.length < 3 || desiredUsername.length > 20) {
      return reply.status(400).send({ error: "Username must be 3-20 characters" });
    }
    if (!USERNAME_REGEX.test(desiredUsername)) {
      return reply.status(400).send({
        error: "Username can only contain lowercase letters, numbers, hyphens, underscores. Must start and end with a letter or number.",
      });
    }
    if (!isUsernameAvailable(desiredUsername)) {
      return reply.status(409).send({
        error: `Username '${desiredUsername}' is already taken.`,
      });
    }
    // Also check the username→appId mapping (wallets created via POST /)
    if (getAppIdByUsername(desiredUsername) !== undefined) {
      return reply.status(409).send({
        error: `Username '${desiredUsername}' is already taken.`,
      });
    }
  }

  const resultPromise = new Promise<string>((resolve, reject) => {
    appCreationQueue = appCreationQueue.then(async () => {
      try {
        const newApp = await createApp(desiredUsername);
        if (balance !== undefined && balance > 0) {
          await transferToApp(newApp.id, balance);
        }
        // Use custom username if provided, otherwise fall back to auto-generated app name
        const username = desiredUsername || newApp.name;
        try {
          await createLightningAddress(newApp.id, username);
        } catch (laErr) {
          fastify.log.warn(
            { err: laErr, appId: newApp.id, username },
            "Lightning address creation failed — returning pairing URI without it",
          );
        }
        // Save username → appId so LNURL pay and topup can find this wallet
        saveUsernameAppId(username, newApp.id);
        // Store connection secret in memory (fast path) and mapping file (cross-machine)
        usernameConnectionSecret.set(username, newApp.pairingUri);
        saveUsernamePairingUri(username, newApp.pairingUri);
        await sleep(1); // enforce 1 ms gap between creations
        resolve(`${newApp.pairingUri}&lud16=${username}@faucet.shopstrhub.store`);
      } catch (error) {
        console.error(error);
        reject(error);
      }
    });
  });

  try {
    return await resultPromise;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    reply.status(500).send({ error: errorMessage });
    throw error;
  }
});

fastify.post<{ Params: { name: string } }>(
  "/wallets/:name/topup",
  async (request, reply) => {
    const { name } = request.params;
    const query = request.query as { amount?: string } | undefined;
    const body = request.body as { amount?: string } | undefined;
    const amount = body?.amount
      ? parseInt(body.amount, 10)
      : query?.amount
        ? parseInt(query.amount, 10)
        : undefined;

    try {
      if (!name || !amount) {
        throw new Error("missing parameters");
      }

      // in case lightning address was passed, only take the username component
      const [appName] = name.split("@");

      console.log(`Looking up app by username: ${appName}`);

      // Look up the app ID from our mapping
      const appId = getAppIdByUsername(appName);
      if (!appId) {
        // Fall back to searching by app name (for legacy wallet creation)
        const appsResponse = await fetch(
          new URL(
            `/api/apps?filters=${JSON.stringify({ name: appName })}`,
            getAlbyHubUrl(),
          ),
          {
            headers: getHeaders(),
          },
        );

        if (!appsResponse.ok) {
          throw new Error(`Failed to list apps: ${appsResponse.status}`);
        }

        const apps = (await appsResponse.json()) as {
          apps: {
            id: number;
            name: string;
          }[];
        };
        if (apps.apps.length !== 1) {
          throw new Error(
            `Wallet not found: no matching app for '${appName}'. The wallet may not have been created by this faucet instance.`,
          );
        }
        const targetApp = apps.apps.find((app) => app.name === appName);

        if (!targetApp) {
          throw new Error(`App not found: ${appName}.`);
        }

        console.log(
          `Found app ${appName} (ID: ${targetApp.id}), transferring ${amount} sats...`,
        );
        await transferToApp(targetApp.id, amount);
      } else {
        console.log(
          `Found app by mapping: ${appName} (ID: ${appId}), transferring ${amount} sats...`,
        );
        await transferToApp(appId, amount);
      }

      return reply.send({
        message: "Payment successful",
        amount: amount,
      });
    } catch (error) {
      console.error("Top up failed:", error);
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      reply.status(500).send({ error: errorMessage });
    }
  },
);

fastify.post("/make-invoice", async (request, reply) => {
  const query = request.query as
    | { amount?: string; description?: string }
    | undefined;
  const body = request.body as
    | { amount?: string; description?: string }
    | undefined;
  const description = body?.description || query?.description || undefined;
  const amountSat = body?.amount
    ? parseInt(body.amount, 10)
    : query?.amount
      ? parseInt(query.amount, 10)
      : undefined;

  try {
    if (!amountSat) {
      throw new Error("missing amount parameter");
    }

    const invoiceResponse = await fetch(
      new URL("/api/invoices", getAlbyHubUrl()),
      {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({
          amount: amountSat * 1000,
          ...(description ? { description } : {}),
        }),
      },
    );

    if (!invoiceResponse.ok) {
      throw new Error(
        "Failed to create invoice: " + (await invoiceResponse.text()),
      );
    }

    const result = await invoiceResponse.json();
    return reply.send(result);
  } catch (error) {
    console.error("Make invoice failed:", error);
    const errorMessage = error instanceof Error ? error.message : String(error);
    reply.status(500).send({ error: errorMessage });
  }
});

fastify.post("/pay-invoice", async (request, reply) => {
  const query = request.query as { invoice?: string } | undefined;
  const body = request.body as { invoice?: string } | undefined;
  const invoice = body?.invoice || query?.invoice;

  try {
    if (!invoice) {
      throw new Error("missing invoice parameter");
    }

    const paymentResponse = await fetch(
      new URL(`/api/payments/${invoice}`, getAlbyHubUrl()),
      {
        method: "POST",
        headers: getHeaders(),
      },
    );

    if (!paymentResponse.ok) {
      throw new Error("Payment failed: " + (await paymentResponse.text()));
    }

    const result = await paymentResponse.json();
    return reply.send(result);
  } catch (error) {
    console.error("Pay invoice failed:", error);
    const errorMessage = error instanceof Error ? error.message : String(error);
    reply.status(500).send({ error: errorMessage });
  }
});

// ── LNURL pay endpoint ──────────────────────────────────────────────────────
// Serves LNURL pay metadata and generates invoices for faucet-created wallets.
// This allows LightningAddress (and any LNURL-compatible wallet) to pay to
// addresses like <username>@faucet.shopstrhub.store.

const LNURLP_MIN_SAT = 1;
const LNURLP_MAX_SAT = 100_000_000; // 1 BTC in sats

/** Transaction entry returned by GET /api/transactions */
interface HubTransaction {
  id: number;
  type: string;
  state: string;
  invoice: string;
  description: string;
  descriptionHash: string;
  preimage: string;
  paymentHash: string;
  amount: number;
  amountSat: number;
  amountMsat: number;
  feesPaid: number;
  feesPaidSat: number;
  feesPaidMsat: number;
  updatedAt: string;
  createdAt: string;
  settledAt: string | null;
  appId: number | null;
  failureReason: string;
}

/** Look up a transaction by payment hash via the Hub REST API.
 *  Searches the most recent transactions (up to 500) for a matching paymentHash.
 *  Returns the transaction if found, or null if not found.
 *  This works across all Fly.io machines because it queries the shared Hub backend. */
async function lookupTransactionByHash(paymentHash: string): Promise<HubTransaction | null> {
  try {
    // Search up to 500 recent transactions (5 pages of 100)
    // LNURL-verify is typically called shortly after payment, so the tx will be near the top
    const maxPages = 5;
    const pageSize = 100;
    let offset = 0;

    for (let page = 0; page < maxPages; page++) {
      const url = new URL("/api/transactions", getAlbyHubUrl());
      url.searchParams.set("limit", String(pageSize));
      url.searchParams.set("offset", String(offset));

      const resp = await fetch(url, { headers: getHeaders() });
      if (!resp.ok) break;

      const data = (await resp.json()) as { totalCount: number; transactions: HubTransaction[] };
      if (!data.transactions || data.transactions.length === 0) break;

      const match = data.transactions.find((tx) => tx.paymentHash === paymentHash);
      if (match) return match;

      offset += pageSize;
      if (offset >= data.totalCount) break;
    }
  } catch (err) {
    console.error("lookupTransactionByHash error:", err);
  }
  return null;
}

/** Look up the Hub app ID for a given username.
 *  First checks the local mapping file (fast), then falls back to querying
 *  the Hub API (source of truth, works across all Fly machines). */
async function resolveAppId(username: string): Promise<number | null> {
  // 1. Check local mapping file first (fast path)
  const mapped = getAppIdByUsername(username);
  if (mapped !== undefined) return mapped;

  // 2. Fall back: query Hub API for apps matching this name.
  //    Paginate through all results to handle large app lists.
  try {
    const pageSize = 100;
    let offset = 0;
    while (true) {
      const resp = await fetch(
        new URL(
          `/api/apps?filters=${JSON.stringify({ name: username })}&limit=${pageSize}&offset=${offset}`,
          getAlbyHubUrl(),
        ),
        { headers: getHeaders() },
      );
      if (!resp.ok) break;
      const data = (await resp.json()) as {
        apps: Array<{ id: number; name: string }>;
        totalCount: number;
      };
      if (!data.apps || data.apps.length === 0) break;
      const match = data.apps.find((a) => a.name === username);
      if (match) return match.id;
      offset += pageSize;
      if (offset >= data.totalCount) break;
    }
  } catch {
    // ignore
  }

  return null;
}

/** GET /.well-known/lnurlp/<username> — LNURL pay metadata */
fastify.get<{ Params: { username: string } }>(
  "/.well-known/lnurlp/:username",
  async (request, reply) => {
    const { username } = request.params;

    const appId = await resolveAppId(username);
    if (appId === null) {
      return reply.status(404).send({
        status: "ERROR",
        reason: `No wallet found for ${username}`,
      });
    }

    const callbackUrl = `https://faucet.shopstrhub.store/lnurlp/${username}/callback`;

    return reply.send({
      tag: "payRequest",
      callback: callbackUrl,
      minSendable: LNURLP_MIN_SAT * 1000, // msat
      maxSendable: LNURLP_MAX_SAT * 1000, // msat
      metadata: JSON.stringify([
        ["text/plain", `Payment to ${username}@faucet.shopstrhub.store`],
        ["text/identifier", `${username}@faucet.shopstrhub.store`],
      ]),
      commentAllowed: 256,
    });
  },
);

/** GET /lnurlp/<username>/callback?amount=<msats>&comment=<text> — generate invoice */
fastify.get<{ Params: { username: string }; Querystring: { amount?: string; comment?: string } }>(
  "/lnurlp/:username/callback",
  async (request, reply) => {
    const { username } = request.params;
    const { amount: amountMsatStr, comment } = request.query;

    if (!amountMsatStr) {
      return reply.status(400).send({
        status: "ERROR",
        reason: "Missing amount parameter",
      });
    }

    const amountMsat = parseInt(amountMsatStr, 10);
    if (isNaN(amountMsat) || amountMsat < LNURLP_MIN_SAT * 1000) {
      return reply.status(400).send({
        status: "ERROR",
        reason: `Amount must be at least ${LNURLP_MIN_SAT} sats`,
      });
    }

    const amountSat = Math.floor(amountMsat / 1000);
    if (amountSat > LNURLP_MAX_SAT) {
      return reply.status(400).send({
        status: "ERROR",
        reason: `Amount exceeds maximum of ${LNURLP_MAX_SAT} sats`,
      });
    }

    const appId = await resolveAppId(username);
    if (appId === null) {
      return reply.status(404).send({
        status: "ERROR",
        reason: `No wallet found for ${username}`,
      });
    }

    try {
      // Create invoice on the receiver's isolated wallet.
      // First try using a stored pairing URI (fast path).
      // If not available, create a fresh app for the receiver and use its pairing URI.
      let paymentRequest: string | undefined;
      let paymentHash: string | undefined;

      let pairingUri = getPairingUriByUsername(username);

      // If no stored pairing URI, we need to create one.
      // Check if an app already exists for this username.
      if (!pairingUri) {
        const existingAppId = await resolveAppId(username);
        if (existingAppId) {
          // App exists but we lost the pairing URI. Create a secondary app
          // for LNURL receiving with a unique name.
          const lnurlpName = `${username}-lnurlp`;
          try {
            const newApp = await createApp(lnurlpName);
            pairingUri = newApp.pairingUri;
            saveUsernamePairingUri(username, pairingUri);
            saveUsernameAppId(username, newApp.id);
            fastify.log.info({ username, lnurlpName, appId: newApp.id }, "Created secondary LNURL app for receiver");
          } catch (createErr) {
            fastify.log.error({ err: createErr, username }, "Failed to create secondary LNURL app");
          }
        } else {
          // No app exists, create one with the username
          try {
            const newApp = await createApp(username);
            pairingUri = newApp.pairingUri;
            saveUsernamePairingUri(username, pairingUri);
            saveUsernameAppId(username, newApp.id);
            fastify.log.info({ username, appId: newApp.id }, "Created fresh app for LNURL receiver");
          } catch (createErr) {
            fastify.log.error({ err: createErr, username }, "Failed to create app for LNURL receiver");
          }
        }
      }

      if (pairingUri) {
        try {
          const { NWCClient } = await import("@getalby/sdk");
          const nwcClient = new NWCClient({ nostrWalletConnectUrl: pairingUri });
          const invResult = await nwcClient.makeInvoice({
            amount: amountMsat,
            description: comment || `Payment to ${username}@faucet.shopstrhub.store`,
          });
          paymentRequest = invResult.invoice;
          paymentHash = invResult.payment_hash;
        } catch (nwcErr) {
          console.error("NWC makeInvoice failed:", nwcErr);
        }
      }

      // Fallback: Hub REST API (main wallet) — payment won't credit receiver's app
      if (!paymentRequest) {
        const invoiceResponse = await fetch(
          new URL("/api/invoices", getAlbyHubUrl()),
          {
            method: "POST",
            headers: getHeaders(),
            body: JSON.stringify({
              amount: amountMsat,
              ...(comment ? { description: comment } : {}),
            }),
          },
        );

        if (!invoiceResponse.ok) {
          throw new Error(
            "Failed to create invoice: " + (await invoiceResponse.text()),
          );
        }

        const result = (await invoiceResponse.json()) as {
          paymentRequest?: string;
          invoice?: string;
          paymentHash?: string;
        };
        paymentRequest = result.paymentRequest || result.invoice;
        paymentHash = result.paymentHash;
      }

      if (!paymentRequest) {
        throw new Error("No payment request in invoice response");
      }

      return reply.send({
        pr: paymentRequest,
        routes: [],
        verify: paymentHash
          ? `https://faucet.shopstrhub.store/lnurlp/${username}/verify?payment_hash=${paymentHash}`
          : undefined,
      });
    } catch (error) {
      console.error("LNURL callback failed:", error);
      const errorMessage = error instanceof Error ? error.message : String(error);
      return reply.status(500).send({
        status: "ERROR",
        reason: errorMessage,
      });
    }
  },
);

/** GET /lnurlp/<username>/verify?payment_hash=<hash> — LNURL-verify endpoint */
fastify.get<{ Params: { username: string }; Querystring: { payment_hash?: string } }>(
  "/lnurlp/:username/verify",
  async (request, reply) => {
    const { username } = request.params;
    const { payment_hash } = request.query;

    if (!payment_hash) {
      return reply.status(400).send({
        status: "ERROR",
        reason: "Missing payment_hash parameter",
      });
    }

    const appId = await resolveAppId(username);
    if (appId === null) {
      return reply.status(404).send({
        status: "ERROR",
        reason: `No wallet found for ${username}`,
      });
    }

    try {
      // Primary: look up the transaction via Hub REST API.
      // This works across all Fly.io machines because it queries the
      // shared Hub backend directly — no per-process NWC session needed.
      const txResult = await lookupTransactionByHash(payment_hash);
      if (txResult) {
        const settled = txResult.state === "settled" && !!txResult.settledAt;
        return reply.send({
          status: "OK",
          settled,
          preimage: settled ? (txResult.preimage || null) : null,
        });
      }

      // Fallback: NWC persistent client (same session that created the invoice)
      const nwcClient = persistentNwcClients.get(username);
      if (nwcClient) {
        try {
          const result = await nwcClient.lookupInvoice({ payment_hash });
          const settled = !!result.settled_at;
          return reply.send({
            status: "OK",
            settled,
            preimage: settled ? (result.preimage || null) : null,
          });
        } catch (nwcErr) {
          console.error("NWC lookup error:", nwcErr);
        }
      }

      // Last resort: create a new NWC client from stored connection secret
      // Try in-memory first, then mapping file (cross-machine)
      let pairingUri = usernameConnectionSecret.get(username);
      if (!pairingUri) {
        pairingUri = getPairingUriByUsername(username) || undefined;
      }
      if (pairingUri) {
        try {
          const { NWCClient } = await import("@getalby/sdk");
          const fallbackClient = new NWCClient({ nostrWalletConnectUrl: pairingUri });
          try {
            const result = await fallbackClient.lookupInvoice({ payment_hash });
            const settled = !!result.settled_at;
            return reply.send({
              status: "OK",
              settled,
              preimage: settled ? (result.preimage || null) : null,
            });
          } finally {
            fallbackClient.close();
          }
        } catch (nwcErr) {
          console.error("NWC fallback lookup error:", nwcErr);
        }
      }

      return reply.send({ status: "OK", settled: false, preimage: null });
    } catch (error) {
      console.error("LNURL verify failed:", error);
      return reply.send({
        status: "OK",
        settled: false,
        preimage: null,
      });
    }
  },
);

const USERNAME_REGEX = /^[a-z0-9][a-z0-9_-]{1,18}[a-z0-9]$/;

fastify.post<{ Body: { desiredUsername?: string } }>(
  "/create-custom-identity",
  async (request, reply) => {
    const desiredUsername = request.body?.desiredUsername?.toLowerCase().trim();

    try {
      // 1. Validate username
      if (!desiredUsername) {
        return reply.status(400).send({ error: "Username is required" });
      }
      if (desiredUsername.length < 3 || desiredUsername.length > 20) {
        return reply
          .status(400)
          .send({ error: "Username must be 3-20 characters" });
      }
      if (!USERNAME_REGEX.test(desiredUsername)) {
        return reply.status(400).send({
          error:
            "Username can only contain lowercase letters, numbers, hyphens, underscores. Must start and end with a letter or number.",
        });
      }

      // 2. Check availability
      if (!isUsernameAvailable(desiredUsername)) {
        return reply.status(409).send({
          error: `Username '${desiredUsername}' is already taken`,
        });
      }

      const relayHealth = await checkRelayHealth(DEFAULT_RELAYS);
      const healthyRelays = relayHealth
        .filter((r) => r.status === "healthy")
        .map((r) => r.url);

      // 4. Generate Nostr keys
      const identity = generateNostrIdentity();

      // 5. Create test wallet via Alby Hub
      let wallet;
      let newApp: { id: number; appPubkey?: string; pairingUri: string; name: string } | null = null;
      try {
        newApp = await createApp(desiredUsername);
        if (healthyRelays.length > 0) {
          // transfer sats to the new app
          await transferToApp(newApp.id, 10000);
        }
        try {
          await createLightningAddress(newApp.id, desiredUsername);
        } catch (laErr) {
          fastify.log.warn(
            { err: laErr, appId: newApp.id, username: desiredUsername },
            "Lightning address creation failed — continuing without it",
          );
        }
        wallet = {
          lightningAddress: `${desiredUsername}@faucet.shopstrhub.store`,
          connectionSecret: `${newApp.pairingUri}&lud16=${desiredUsername}@faucet.shopstrhub.store`,
        };
        saveUsernameAppId(desiredUsername, newApp.id);
        saveUsernamePairingUri(desiredUsername, newApp.pairingUri);
      } catch (walletErr) {
        console.error("Wallet creation failed:", walletErr);
        // Clean up: delete the partially-created app
        if (newApp?.id) {
          try {
            const appId = newApp.id;
            // Fetch the full app details to get appPubkey
            const listResp = await fetch(
              new URL("/api/apps", getAlbyHubUrl()),
              { headers: getHeaders() }
            );
            if (listResp.ok) {
              const { apps } = await listResp.json() as { apps: Array<{ id: number; appPubkey: string }> };
              const orphanedApp = apps.find((a: { id: number }) => String(a.id) === String(appId));
              if (orphanedApp?.appPubkey) {
                await deleteApp(orphanedApp.appPubkey);
              }
            }
          } catch {
            // non-critical cleanup, swallow error
          }
        }
        const message =
          walletErr instanceof Error ? walletErr.message : String(walletErr);
        return reply.status(400).send({
          error: `Wallet creation failed for this username: ${message}. Please try a different username.`,
        });
      }

      // 6. Save NIP-05 entry with healthy relays
      addNip05Entry(desiredUsername, identity.pubkeyHex, healthyRelays);
      const nip05 = getNip05Address(desiredUsername);
      const lightningAddress = `${desiredUsername}@faucet.shopstrhub.store`;

      return reply.send({
        success: true,
        username: desiredUsername,
        identity: {
          npub: identity.npub,
          nsec: identity.nsec,
          pubkeyHex: identity.pubkeyHex,
        },
        wallet: {
          lightningAddress,
          connectionSecret: wallet.connectionSecret,
        },
        nip05,
        relayHealth,
      });
    } catch (error) {
      console.error("Create identity failed:", error);
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      reply.status(500).send({ error: errorMessage });
    }
  }
);

const start = async () => {
  try {
    await fastify.listen({
      port: parseInt(process.env.PORT || "3000"),
      host: "0.0.0.0",
    });

    (async () => {
      while (true) {
        try {
          await cleanupUnusedApps();
        } catch (err) {
          fastify.log.error({ err }, "cleanupUnusedApps failed");
        }
        await sleep(60 * 60 * 1000); // 1 hour
      }
    })();
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};

start();
