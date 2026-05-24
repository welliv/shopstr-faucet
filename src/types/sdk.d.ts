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
    makeHoldInvoice(opts: {
      amount: number;
      description?: string;
      payment_hash: string;
    }): Promise<{
      invoice: string;
      payment_hash: string;
    }>;
    settleHoldInvoice(opts: { preimage: string }): Promise<unknown>;
    settle_hold_invoice(opts: { preimage: string }): Promise<unknown>;
    cancelHoldInvoice(opts: { payment_hash: string }): Promise<unknown>;
    cancel_hold_invoice(opts: { payment_hash: string }): Promise<unknown>;
    lookupInvoice(opts: {
      payment_hash?: string;
      invoice?: string;
    }): Promise<{
      settled_at?: string;
      preimage?: string;
      amount?: number;
      invoice?: string;
      state?: string;
      description?: string;
    }>;
    payInvoice(opts: { invoice: string }): Promise<{
      preimage: string;
      fees_paid?: number;
    }>;
    getBalance(): Promise<{ balance: number }>;
    subscribeNotifications(
      callback: (notification: {
        notification_type: string;
        notification: {
          amount: number;
          description?: string;
          preimage?: string;
        };
      }) => void,
      notificationTypes: string[]
    ): Promise<() => void>;
    close(): void;
  }
}
