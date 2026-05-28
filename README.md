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
- Full LNURL-pay and LNURL-verify support

## Features

- Custom username (3–20 chars, a-z, 0-9, - _)
- Username availability check
- Relay health indicators (multiple default relays)
- Copy buttons for all fields (npub, nsec, connection secret, lightning address)
- Download identity as .txt file
- Dark theme with Shopstr branding
- Tight integration with local Alby Hub

## Development

```bash
# Install dependencies
yarn install

# Build & run locally
yarn build
yarn start
```

The service runs on a Linux VPS behind Nginx (reverse proxy + SSL via Let's Encrypt). No Fly.io is used.

## Tech Stack

- **Backend:** Node.js / Fastify
- **Lightning & NWC:** Alby Hub API + NWC protocol
- **Nostr:** nostr-tools
- **Hosting:** Linux VPS (GCP) with Nginx + systemd
- **Domain:** shopstrhub.store
- **SSL:** Let's Encrypt

This is the maintained `shopstr` branch with all customizations for the Shopstr project.
