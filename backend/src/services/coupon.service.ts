import { couponRepository, type CouponRecord } from '../repositories/coupon.repository.js';
import { ServiceUnavailableError } from '../errors/AppError.js';
import { formatPrice, storefrontLinkSchema, storefrontSettingsSchema, type CouponValidatePayload } from '@circleup/shared';
import { getConfiguredWhatsappNumber, settingsRepository } from '../repositories/settings.repository.js';

export function isPubliclyAdvertisableCoupon(coupon: CouponRecord, now = Date.now()): boolean {
  return coupon.isActive
    && coupon.targetTier === 'ALL'
    && coupon.appliesTo === 'ALL'
    && !coupon.assignedCustomerId
    && !coupon.assignedCustomerEmail
    && (coupon.discountType === 'PERCENTAGE' || coupon.discountType === 'FLAT')
    && (!coupon.startsAt || Date.parse(coupon.startsAt) <= now)
    && (!coupon.expiresAt || Date.parse(coupon.expiresAt) > now)
    && (coupon.usageLimit === undefined || coupon.usageCount < coupon.usageLimit);
}

export const couponService = {
  async getStorefrontSettings() {
    const [coupons, settings] = await Promise.all([
      couponRepository.listPromotions(),
      settingsRepository.getSettings(),
    ]);
    const now = Date.now();
    const visible = coupons.filter((coupon) => isPubliclyAdvertisableCoupon(coupon, now));
    const header = visible.find((coupon) => coupon.showInHeader);
    const exit = visible.find((coupon) => coupon.showInExitIntent);
    const announcementLink = storefrontLinkSchema.safeParse(settings.announcementLink);

    let settingsHeaderActive = settings.isAnnouncementActive
      && (!settings.announcementStartsAt || Date.parse(settings.announcementStartsAt) <= now)
      && (!settings.announcementEndsAt || Date.parse(settings.announcementEndsAt) > now);
    let linkedAnnouncementCode: string | undefined;

    if (!header && settingsHeaderActive && settings.announcementCouponCode?.trim()) {
      const linked = await couponRepository.findByCode(settings.announcementCouponCode);
      if (linked && isPubliclyAdvertisableCoupon(linked, now)) {
        linkedAnnouncementCode = linked.code;
      } else {
        // Never advertise disabled, expired, exhausted, or customer-restricted coupons
        settingsHeaderActive = false;
      }
    }

    const payload = storefrontSettingsSchema.safeParse({
      header: header ? {
        text: header.headerBannerText || `${header.code}: ${header.description || 'Special discount'}`,
        link: '/new-arrivals',
        code: header.code,
        ctaLabel: header.headerCtaLabel,
        isActive: true,
      } : {
        text: settings.announcementText,
        link: announcementLink.success ? announcementLink.data : '/new-arrivals',
        ...(linkedAnnouncementCode ? { code: linkedAnnouncementCode, ctaLabel: 'Copy Code' } : {}),
        isActive: settingsHeaderActive,
      },
      exitOffer: exit ? {
        code: exit.code,
        headline: exit.popupHeadline || 'Your next favorite find is waiting',
        subtext: exit.popupSubtext || 'Take a small thank-you toward something one of a kind.',
        badgeText: exit.popupBadgeText || (exit.discountType === 'PERCENTAGE'
          ? `${exit.value}% off` : `${formatPrice(exit.value)} off`),
        targetPages: exit.targetPages,
        cooldownHours: exit.cooldownHours,
      } : null,
      automaticCodes: visible.filter((coupon) => coupon.autoApply).map((coupon) => coupon.code),
      whatsappNumber: settings.isWhatsappVerified ? getConfiguredWhatsappNumber(settings.whatsappNumber) : '',
    });
    if (!payload.success) {
      throw new ServiceUnavailableError('Storefront promotions are temporarily unavailable.', 'PROMOTIONS_UNAVAILABLE');
    }
    return payload.data;
  },
  validateCoupon(payload: CouponValidatePayload, verifiedCustomerId?: string) {
    return couponRepository.quote(payload, verifiedCustomerId);
  },
};
