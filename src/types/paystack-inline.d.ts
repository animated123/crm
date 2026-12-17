declare module '@paystack/inline-js' {
  export interface PaystackTransactionLoadEvent {
    id: number;
    customer?: Record<string, unknown>;
    accessCode: string;
  }

  export interface PaystackTransactionSuccessEvent {
    id: number;
    reference: string;
    message: string;
  }

  export interface PaystackTransactionErrorEvent {
    message: string;
  }

  export interface PaystackResumeCallbacks {
    onLoad?: (response: PaystackTransactionLoadEvent) => void;
    onSuccess?: (response: PaystackTransactionSuccessEvent) => void;
    onCancel?: () => void;
    onError?: (error: PaystackTransactionErrorEvent) => void;
  }

  export default class PaystackPop {
    id: string;
    isLoaded(): boolean;
    resumeTransaction(accessCode: string, callbacks?: PaystackResumeCallbacks): unknown;
    cancelTransaction(transactionOrId: unknown): void;
  }
}
