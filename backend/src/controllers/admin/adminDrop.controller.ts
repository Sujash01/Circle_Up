import type { Request, Response, NextFunction } from 'express';
import type { DropDraft } from '@circleup/shared';
import { auditService } from '../../services/audit.service.js';
import { dropService } from '../../services/drop.service.js';
import { invalidateHomepageCache } from '../../services/homepage.service.js';
import { sendSuccess } from '../../utils/apiResponse.js';

type Change = Parameters<typeof dropService.change>[0];

export const adminDropController = {
  async list(_req: Request, res: Response, next: NextFunction) {
    try {
      sendSuccess(res, await dropService.overview());
    } catch (error) {
      next(error);
    }
  },

  async detail(req: Request, res: Response, next: NextFunction) {
    try {
      sendSuccess(res, await dropService.detail(req.params.id!));
    } catch (error) {
      next(error);
    }
  },

  async releaseProduct(req: Request, res: Response, next: NextFunction) {
    try {
      const id = req.params.id!;
      await dropService.releaseProduct(id);
      await auditService.record({ actor: req.adminUser, action: 'DROP_PRODUCT_RELEASE', entity: 'Product', entityId: id, req });
      sendSuccess(res, { id });
    } catch (error) {
      next(error);
    }
  },

  change(action: Change['action']) {
    return async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { version, expectedActiveId, scheduledAt, ...fields } = req.body;
        const payload = action === 'create' || action === 'update' ? fields as DropDraft : undefined;
        const id = await dropService.change({ action, id: req.params.id, version, expectedActiveId, scheduledAt, payload });
        if (action === 'publish') invalidateHomepageCache();
        await auditService.record({
          actor: req.adminUser, action: `DROP_${action.toUpperCase()}`, entity: 'Drop',
          entityId: id, diff: payload ?? { scheduledAt, expectedActiveId }, req,
        });
        sendSuccess(res, { id }, { statusCode: action === 'create' ? 201 : 200 });
      } catch (error) {
        next(error);
      }
    };
  },
};

