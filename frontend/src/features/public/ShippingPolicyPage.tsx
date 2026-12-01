import { Truck, MapPin, Gift, Clock } from 'lucide-react';
import { Link } from 'react-router-dom';
import { CHECKOUT_SHIPPING, formatPrice } from '@circleup/shared';

export function ShippingPolicyPage() {
  return (
    <div className="max-w-4xl mx-auto py-10 px-4 sm:px-6 space-y-8 text-cocoa">
      <div className="border-b border-[#1e2a1c]/15 pb-6">
        <span className="text-[0.7rem] uppercase tracking-widest font-bold text-terracotta block mb-1">
          CircleUp Policies
        </span>
        <h1 className="font-display text-3xl sm:text-4xl font-bold text-forest-deep">
          Shipping & Delivery Policy
        </h1>
        <p className="mt-2 text-xs text-cocoa/70">
          Last updated: December 2026 • Pan-India deliveries packaged sustainably.
        </p>
      </div>

      <div className="space-y-6 text-xs sm:text-sm leading-relaxed">
        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-forest-deep flex items-center gap-2">
            <Gift className="size-4 text-forest shrink-0" />
            1. Free Shipping & Delivery Rates
          </h2>
          <p>
            We offer <strong>Free Standard Shipping</strong> across India on orders with an items subtotal of <strong>{formatPrice(CHECKOUT_SHIPPING.freeThresholdPaise)}</strong> or more after discounts. For orders below this threshold, a flat delivery fee of <strong>{formatPrice(CHECKOUT_SHIPPING.standardFeePaise)}</strong> applies nationwide.
            Empty bags have no shipping charge.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-forest-deep flex items-center gap-2">
            <Clock className="size-4 text-forest shrink-0" />
            2. Shipping & Delivery Estimates
          </h2>
          <ul className="list-disc pl-5 space-y-1.5 text-cocoa/85">
            <li>Shipping timelines are estimates and may vary depending on the courier and location.</li>
            <li>Courier delays may occasionally be beyond our control.</li>
            <li>CircleUp will assist customers with tracking their orders and keeping them updated.</li>
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-forest-deep flex items-center gap-2">
            <Truck className="size-4 text-forest shrink-0" />
            3. Order Tracking & Delivery Issues
          </h2>
          <p>
            As soon as your package is dispatched with our courier partner, we share your tracking details so you can follow your shipment. You can also view order progress in the{' '}
            <Link to="/account" className="text-forest underline font-semibold">
              Customer Portal
            </Link>
            , and our team will assist with tracking and keeping you updated.
          </p>
          <p>
            If your order arrives damaged, incorrect, or missing an item, please contact CircleUp within <strong>24 hours</strong> of delivery with an unboxing video and photographs of the item and packaging. Review full details in our{' '}
            <Link to="/returns-refunds" className="text-forest underline font-semibold">
              Returns &amp; Refunds Policy
            </Link>
            .
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-forest-deep flex items-center gap-2">
            <MapPin className="size-4 text-forest shrink-0" />
            4. Eco-Friendly Packaging
          </h2>
          <p>
            Every CircleUp order is packaged using plastic-free, recyclable paper wrap and recycled cardboard mailers, honoring our core mission to minimize textile and shipping waste.
          </p>
        </section>
      </div>
    </div>
  );
}
