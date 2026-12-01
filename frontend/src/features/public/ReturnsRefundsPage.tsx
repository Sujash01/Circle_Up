import { ArrowLeftRight, AlertCircle, Sparkles, ShieldAlert } from 'lucide-react';
import { Link } from 'react-router-dom';

export function ReturnsRefundsPage() {
  return (
    <div className="max-w-4xl mx-auto py-10 px-4 sm:px-6 space-y-8 text-cocoa">
      <div className="border-b border-[#1e2a1c]/15 pb-6">
        <span className="text-[0.7rem] uppercase tracking-widest font-bold text-terracotta block mb-1">
          CircleUp Policies
        </span>
        <h1 className="font-display text-3xl sm:text-4xl font-bold text-forest-deep">
          Returns &amp; Refunds Policy
        </h1>
        <p className="mt-2 text-xs text-cocoa/70">
          Last updated: December 2026 • Exchanges, returns &amp; refunds, order issues, and pre-loved finds.
        </p>
      </div>

      <div className="space-y-6 text-xs sm:text-sm leading-relaxed">
        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-forest-deep flex items-center gap-2">
            <ArrowLeftRight className="size-4 text-forest shrink-0" />
            1. Exchanges
          </h2>
          <ul className="list-disc pl-5 space-y-1.5 text-cocoa/85">
            <li>Exchanges are accepted within <strong>3 days</strong> of receiving the order.</li>
            <li>Reverse shipping charges are borne by the customer.</li>
            <li>Alternatively, you may exchange items directly at the store.</li>
            <li>Items must be returned in their original condition, unused and without any damage.</li>
          </ul>
          <p className="text-cocoa/85">
            Eligible requests are processed strictly as exchanges and do not make orders eligible for a refund.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-forest-deep flex items-center gap-2">
            <ShieldAlert className="size-4 text-forest shrink-0" />
            2. Returns &amp; Refunds
          </h2>
          <p>
            We do not offer returns or refunds for change of mind, fit, styling preferences, or sizing issues. Please check product descriptions, measurements, and pictures carefully before placing your order.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-forest-deep flex items-center gap-2">
            <AlertCircle className="size-4 text-forest shrink-0" />
            3. Order Issues (Damaged, Incorrect, or Missing Items)
          </h2>
          <p>
            In case of a damaged, incorrect, or missing item:
          </p>
          <ul className="list-disc pl-5 space-y-1.5 text-cocoa/85">
            <li>Please contact CircleUp within <strong>24 hours</strong> of delivery.</li>
            <li>You must provide an unboxing video along with photographs of the item and packaging.</li>
            <li>CircleUp will review the evidence and assist accordingly.</li>
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-forest-deep flex items-center gap-2">
            <Sparkles className="size-4 text-forest shrink-0" />
            4. Pre-Loved &amp; Unique Finds
          </h2>
          <p>
            Many CircleUp items are pre-loved, thrifted, or one-of-a-kind. Minor signs of wear and variations in colour, texture, or finish may be present. We make every effort to accurately photograph and describe each item, though colours may appear slightly different depending on your screen.
          </p>
          <p className="pt-1">
            For assistance with an exchange or order issue, please{' '}
            <Link to="/contact" className="text-forest underline font-semibold">
              contact CircleUp
            </Link>{' '}
            or email{' '}
            <a href="mailto:care@circleuponline.com" className="text-forest underline font-semibold">
              care@circleuponline.com
            </a>
            . See our{' '}
            <Link to="/terms" className="text-forest underline font-semibold">
              Terms &amp; Conditions
            </Link>{' '}
            for payment, cancellation, holds, and rental policies.
          </p>
        </section>
      </div>
    </div>
  );
}
