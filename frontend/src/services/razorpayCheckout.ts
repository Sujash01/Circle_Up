export interface RazorpayCheckoutInstance {
  open(): void;
  on(event: string, handler: (response: unknown) => void): void;
}

export type RazorpayCheckoutConstructor = new (options: unknown) => RazorpayCheckoutInstance;

/** Construct and launch Checkout without changing the durable order/payment state. */
export function launchRazorpayCheckout(
  Razorpay: RazorpayCheckoutConstructor,
  options: unknown,
  onFailure: (instance: RazorpayCheckoutInstance) => void,
): RazorpayCheckoutInstance {
  const instance = new Razorpay(options);
  onFailure(instance);
  instance.open();
  return instance;
}
