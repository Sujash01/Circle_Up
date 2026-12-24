import { describe, expect, it, vi } from 'vitest';
import { launchRazorpayCheckout, type RazorpayCheckoutInstance } from '../src/services/razorpayCheckout';

describe('Razorpay Checkout launch', () => {
  it('registers payment failure handling and opens Checkout with the backend options', () => {
    const open = vi.fn();
    const on = vi.fn();
    const Constructor = vi.fn(function (this: { open: typeof open; on: typeof on }) {
      this.open = open;
      this.on = on;
    }) as never;
    const options = { key: 'rzp_test_public', order_id: 'order_backend_123' };
    const onFailure = vi.fn((instance: RazorpayCheckoutInstance) => instance.on('payment.failed', vi.fn()));

    const instance = launchRazorpayCheckout(Constructor, options, onFailure);

    expect(Constructor).toHaveBeenCalledWith(options);
    expect(onFailure).toHaveBeenCalledWith(instance);
    expect(on).toHaveBeenCalledWith('payment.failed', expect.any(Function));
    expect(open).toHaveBeenCalledOnce();
  });

  it('surfaces a synchronous popup launch failure to the caller for checkout recovery', () => {
    const open = vi.fn(() => { throw new Error('popup blocked'); });
    const Constructor = vi.fn(function (this: { open: typeof open; on: () => void }) {
      this.open = open;
      this.on = () => undefined;
    }) as never;

    expect(() => launchRazorpayCheckout(Constructor, {}, () => undefined)).toThrow('popup blocked');
    expect(open).toHaveBeenCalledOnce();
  });
});
