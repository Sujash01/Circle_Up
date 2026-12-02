import React from 'react';
import { describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { PrivacyPolicyPage } from '../src/features/public/PrivacyPolicyPage';
import { TermsPage } from '../src/features/public/TermsPage';
import { ReturnsRefundsPage } from '../src/features/public/ReturnsRefundsPage';
import { ShippingPolicyPage } from '../src/features/public/ShippingPolicyPage';

describe('Frontend Legal Policies & Terms Suites (P2-7)', () => {
  it('renders PrivacyPolicyPage with ethical privacy commitment', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <BrowserRouter>
          <PrivacyPolicyPage />
        </BrowserRouter>
      );
    });

    expect(container.textContent).toContain('Privacy Policy');
    expect(container.textContent).toContain('Our Commitment to Your Privacy');
    expect(container.textContent).toContain('care@circleuponline.com');

    // Confirm AGENTS.md rule: Zero model photos anywhere
    const images = container.querySelectorAll('img');
    expect(images.length).toBe(0);

    root.unmount();
    container.remove();
  });

  it('renders TermsPage with one-of-one vintage pieces, payment/cancellation, holds, and rental policies', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <BrowserRouter>
          <TermsPage />
        </BrowserRouter>
      );
    });

    expect(container.textContent).toContain('Terms & Conditions');
    expect(container.textContent).toContain('Unique & One-of-One Vintage Pieces');
    expect(container.textContent).toContain('Integer Paise Precision');
    expect(container.textContent).toContain('Orders are confirmed only after full payment has been received');
    expect(container.textContent).toContain('We do not offer Cash on Delivery (COD)');
    expect(container.textContent).toContain('48 hours');
    expect(container.textContent).toContain('Once an order has been dispatched, cancellation requests cannot be accommodated');
    expect(container.textContent).toContain('Items can be reserved only upon advance payment');
    expect(container.textContent).toContain('14 days');
    expect(container.textContent).toContain('Submit a booking request from a rental listing or contact CircleUp on WhatsApp');
    expect(container.textContent).toContain('picked up from and returned to the store');
    expect(container.textContent).not.toContain('via WhatsApp UPI or Cash on Delivery');

    root.unmount();
    container.remove();
  });

  it('renders ReturnsRefundsPage with distinct Exchanges, Returns & Refunds, Order Issues, and Pre-Loved sections', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <BrowserRouter>
          <ReturnsRefundsPage />
        </BrowserRouter>
      );
    });

    expect(container.textContent).toContain('Returns & Refunds Policy');
    expect(container.textContent).toContain('1. Exchanges');
    expect(container.textContent).toContain('within 3 days of receiving the order');
    expect(container.textContent).toContain('Reverse shipping charges are borne by the customer');
    expect(container.textContent).toContain('exchange items directly at the store');
    expect(container.textContent).toContain('original condition, unused and without any damage');
    expect(container.textContent).toContain('do not make orders eligible for a refund');
    expect(container.textContent).toContain('2. Returns & Refunds');
    expect(container.textContent).toContain('We do not offer returns or refunds for change of mind, fit, styling preferences, or sizing issues');
    expect(container.textContent).toContain('24 hours of delivery');
    expect(container.textContent).toContain('unboxing video');
    expect(container.textContent).not.toContain('7-Day');
    expect(container.textContent).not.toContain('within 7 days');
    expect(container.textContent).not.toContain('refunds are initiated within 48 hours');

    root.unmount();
    container.remove();
  });

  it('renders ShippingPolicyPage with estimated timelines, tracking assistance, and courier delay notice', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <BrowserRouter>
          <ShippingPolicyPage />
        </BrowserRouter>
      );
    });

    expect(container.textContent).toContain('Shipping & Delivery Policy');
    expect(container.textContent).toContain('₹1,000');
    expect(container.textContent).toContain('₹90');
    expect(container.textContent).toContain('Empty bags have no shipping charge');
    expect(container.textContent).toContain('Shipping timelines are estimates and may vary depending on the courier and location');
    expect(container.textContent).toContain('Courier delays may occasionally be beyond our control');
    expect(container.textContent).toContain('CircleUp will assist customers with tracking their orders and keeping them updated');
    expect(container.textContent).toContain('Eco-Friendly Packaging');

    root.unmount();
    container.remove();
  });
});
