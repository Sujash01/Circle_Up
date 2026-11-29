import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { adminEventInputSchema } from '@circleup/shared';
import { BadRequestError } from '../../errors/AppError.js';
import { eventRepository } from '../../repositories/event.repository.js';
import { auditService } from '../../services/audit.service.js';
import { sendSuccess } from '../../utils/apiResponse.js';

function parseInput(body: unknown) {
  const parsed = adminEventInputSchema.safeParse(body);
  if (!parsed.success) throw new BadRequestError('Event fields are invalid.', 'VALIDATION_ERROR', parsed.error.issues.map((issue) => ({ field: issue.path.join('.'), issue: issue.message })));
  return parsed.data;
}

export const adminEventController = {
  async list(_req: Request, res: Response, next: NextFunction) {
    try { return sendSuccess(res, await eventRepository.list(false)); } catch (error) { next(error); }
  },
  async create(req: Request, res: Response, next: NextFunction) {
    try {
      const created = await eventRepository.create(parseInput(req.body));
      await auditService.record({ actor: req.adminUser, action: 'EVENT_CREATE', entity: 'Event', entityId: String(created.id), diff: req.body, req });
      return sendSuccess(res, created, { statusCode: 201 });
    } catch (error) { next(error); }
  },
  async update(req: Request, res: Response, next: NextFunction) {
    try {
      const id = z.string().uuid().parse(req.params.id);
      const { registeredCount: _count, ...input } = parseInput(req.body);
      const updated = await eventRepository.update(id, input);
      await auditService.record({ actor: req.adminUser, action: 'EVENT_UPDATE', entity: 'Event', entityId: id, diff: req.body, req });
      return sendSuccess(res, updated);
    } catch (error) { next(error); }
  },
  async delete(req: Request, res: Response, next: NextFunction) {
    try {
      const id = z.string().uuid().parse(req.params.id);
      await eventRepository.delete(id);
      await auditService.record({ actor: req.adminUser, action: 'EVENT_DELETE', entity: 'Event', entityId: id, req });
      return sendSuccess(res, { deleted: true });
    } catch (error) { next(error); }
  },
};
