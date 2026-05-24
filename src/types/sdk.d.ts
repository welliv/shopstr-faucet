declare module "@getalby/sdk" {
  export class NWCClient {
    constructor(opts: { nostrWalletConnectUrl: string });
    lookupInvoice(opts: { payment_hash: string }): Promise<{
      settled_at?: string;
      preimage?: string;
      amount?: number;
      invoice?: string;
      state?: string;
    }>;
    close(): void;
  }
}
