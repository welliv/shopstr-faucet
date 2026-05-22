# Shopstr NWC Faucet

A Nostr Wallet Connect (NWC) faucet for creating test identities and wallets on **shopstrhub.store**.

**[🚰 Launch Faucet → https://faucet.shopstrhub.store](https://faucet.shopstrhub.store)**

## What it does

Create a full test Nostr identity with one click:

- **Nostr key pair** (npub + nsec) generated via nostr-tools
- **Test Lightning address** (e.g. `username@faucet.shopstrhub.store`)
- **NIP-05** automatically configured at the same address
- **NWC connection secret** for programmatic access
- **Auto-funded** with 10,000 sats on creation

## Features

- Custom username (4–20 chars, a-z, 0-9, -\_)
- Username availability check
- Relay health indicators (6 default relays)
- Copy buttons for all fields
- Download identity as .txt file
- Dark theme with Shopstr branding

## Development

```bash
# Install dependencies
yarn install

# Build & run locally
yarn build
yarn start

# Deploy to Fly.io
flyctl deploy
```

## Tech

- **Backend:** Node.js / Fastify
- **Lightning:** Alby Hub API
- **Nostr:** nostr-tools
- **Hosting:** Fly.io
- **Domain:** shopstrhub.store
