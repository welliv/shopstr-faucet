declare module "@getalby/sdk" {
  export class NWCClient {
    constructor(opts: { nostrWalletConnectUrl: string });
    getInfo(): Promise<{
      alias: string;
      methods: string[];
      network?: string;
    }>;
    makeInvoice(opts: {
      amount: number;
      description?: string;
    }): Promise<{
      invoice: string;
      payment_hash: string;
    }>;
    lookupInvoice(opts: {
      payment_hash?: string;
      invoice?: string;
    }): Promise<{
      settled_at?: string;
      preimage?: string;
      amount?: number;
      invoice?: string;
      state?: string;
    }>;
    payInvoice(opts: { invoice: string }): Promise<{
      preimage: string;
      fees_paid?: number;
    }>;
    getBalance(): Promise<{ balance: number }>;
    close(): void;
  }
}
