import { BookOpen, CheckCircle2, AlertTriangle, Scale, Clock, MessageCircle, ShieldAlert } from 'lucide-react';
import { Link } from 'react-router-dom';

export function TermsPage() {
  return (
    <div className="max-w-4xl mx-auto py-10 px-4 sm:px-6 space-y-8 text-cocoa">
      <div className="border-b border-[#1e2a1c]/15 pb-6">
        <span className="text-[0.7rem] uppercase tracking-widest font-bold text-terracotta block mb-1">
          CircleUp Policies
        </span>
        <h1 className="font-display text-3xl sm:text-4xl font-bold text-forest-deep">
          Terms & Conditions
        </h1>
        <p className="mt-2 text-xs text-cocoa/70">
          Last updated: December 2026 • Governing your use of circleuponline.com.
        </p>
      </div>

      <div className="space-y-6 text-xs sm:text-sm leading-relaxed">
        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-forest-deep flex items-center gap-2">
            <BookOpen className="size-4 text-forest shrink-0" />
            1. Agreement to Terms
          </h2>
          <p>
            By browsing, purchasing, or registering an account on CircleUp, you agree to comply with and be bound by these Terms and Conditions. CircleUp operates as a curated online destination for authentic vintage garments, pre-loved fashion, rentals, and handcrafted pieces.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-forest-deep flex items-center gap-2">
            <CheckCircle2 className="size-4 text-forest shrink-0" />
            2. Unique & One-of-One Vintage Pieces
          </h2>
          <p>
            Many CircleUp items are pre-loved, thrifted, or one-of-a-kind. Minor signs of wear and variations in colour, texture, or finish may be present. We make every effort to accurately photograph and describe each item, though colours may appear slightly different depending on your screen.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-forest-deep flex items-center gap-2">
            <Scale className="size-4 text-forest shrink-0" />
            3. Pricing & Integer Paise Precision
          </h2>
          <p>
            All prices on CircleUp are displayed in Indian Rupees (INR) and calculated canonically in integer paise to avoid rounding discrepancies. Prices are subject to change prior to order confirmation. Once your order is placed, the prices and discounts confirmed on your checkout summary remain fixed.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-forest-deep flex items-center gap-2">
            <AlertTriangle className="size-4 text-forest shrink-0" />
            4. Order & Payment Policy
          </h2>
          <ul className="list-disc pl-5 space-y-1.5 text-cocoa/85">
            <li>Orders are confirmed only after full payment has been received.</li>
            <li>We do not offer Cash on Delivery (COD).</li>
            <li>Customers wishing to cancel an order must reach out within <strong>48 hours</strong> of placing it.</li>
            <li>Once an order has been dispatched, cancellation requests cannot be accommodated.</li>
            <li>CircleUp will do its best to assist with cancellation requests made within the 48-hour window; cancellation is not guaranteed.</li>
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-forest-deep flex items-center gap-2">
            <Clock className="size-4 text-forest shrink-0" />
            5. Holds & Reservations
          </h2>
          <ul className="list-disc pl-5 space-y-1.5 text-cocoa/85">
            <li>Items can be reserved only upon advance payment.</li>
            <li>Customers are requested to complete their purchase within <strong>14 days</strong>.</li>
            <li>If the purchase isn&apos;t completed within this period, the reservation may be released so the item can be made available to others.</li>
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-forest-deep flex items-center gap-2">
            <MessageCircle className="size-4 text-forest shrink-0" />
            6. Rentals Policy
          </h2>
          <ul className="list-disc pl-5 space-y-1.5 text-cocoa/85">
            <li>Submit a booking request from a rental listing or contact CircleUp on WhatsApp with questions.</li>
            <li>All rental items must be picked up from and returned to the store.</li>
            <li>Requests are subject to availability and confirmation. CircleUp confirms rental duration, charges, the security deposit if applicable, and return dates before finalising a booking.</li>
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-forest-deep flex items-center gap-2">
            <ShieldAlert className="size-4 text-forest shrink-0" />
            7. Exchanges, Returns & Order Issues
          </h2>
          <p>
            Exchanges are accepted within 3 days of receiving an order (with reverse shipping charges borne by the customer, or direct in-store exchange) provided items are unused, undamaged, and in their original condition. We do not offer returns or refunds for change of mind, fit, styling preferences, or sizing issues. For damaged, incorrect, or missing items, please contact CircleUp within 24 hours of delivery with an unboxing video and photographs of the item and packaging. Full details are set out in our{' '}
            <Link to="/returns-refunds" className="text-forest underline font-semibold">
              Returns &amp; Refunds Policy
            </Link>{' '}
            and{' '}
            <Link to="/shipping-policy" className="text-forest underline font-semibold">
              Shipping &amp; Delivery Policy
            </Link>
            .
          </p>
        </section>
      </div>
    </div>
  );
}
