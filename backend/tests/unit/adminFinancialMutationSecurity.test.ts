import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const routes = readFileSync(resolve(process.cwd(), 'src/routes/admin/admin.routes.ts'), 'utf8');
const controller = readFileSync(resolve(process.cwd(), 'src/controllers/admin/adminOrder.controller.ts'), 'utf8');

function routeDefinition(method: string, path: string): string {
  const escapedPath = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = routes.match(new RegExp(`adminRouter\\.${method}\\(\\s*['"]${escapedPath}['"][\\s\\S]*?\\);`));
  return match?.[0] || '';
}

describe('admin financial mutation security', () => {
  const financialMutationRoutes = [
    ['post', '/orders/:id/cancel'],
    ['put', '/orders/:id/payment-status'],
    ['post', '/orders/:id/refunds'],
    ['post', '/refunds/:refundId/decision'],
    ['post', '/refunds/:refundId/settlement-pending'],
    ['post', '/refunds/:refundId/settlement'],
    ['post', '/refunds/:refundId/failure'],
  ] as const;

  it('requires Owner authorization, CSRF validation, and reauthentication rate limiting on each financial mutation route', () => {
    for (const [method, path] of financialMutationRoutes) {
      const definition = routeDefinition(method, path);
      expect(definition, `${method.toUpperCase()} ${path} is registered`).not.toBe('');
      expect(definition).toContain("requireAdminAuth('owner')");
      expect(definition).toContain('verifyAdminCsrf');
      expect(definition).toContain('adminOrderReauthenticationLimiter');
    }
  });

  it('reauthenticates the Owner password before creating a refund request', () => {
    const start = controller.indexOf('async processRefund(');
    const end = controller.indexOf('async listFinancialOrders(', start);
    const requestHandler = controller.slice(start, end);
    expect(requestHandler).toContain('password: adminCancelOrderSchema.shape.password');
    expect(requestHandler).toContain('adminAuthService.reauthenticateOwner(actor, parsedBody.data.password)');
    expect(requestHandler.indexOf('reauthenticateOwner')).toBeLessThan(requestHandler.indexOf('adminOrderService.requestRefund'));
  });

  it('requires password reauthentication in every financial mutation handler', () => {
    const handlers = [
      ['async cancel(', 'async list(', 'parsed.data.password'],
      ['async markPaymentReceived(', 'async processRefund(', 'body.data.password'],
      ['async processRefund(', 'async listFinancialOrders(', 'parsedBody.data.password'],
      ['async decideRefund(', 'async markRefundPendingSettlement(', 'body.data.password'],
      ['async markRefundPendingSettlement(', 'async settleRefund(', 'body.data.password'],
      ['async settleRefund(', 'async failRefund(', 'body.data.password'],
      ['async failRefund(', 'async recordReturnInspection(', 'body.data.password'],
    ] as const;
    for (const [startMarker, endMarker, passwordPath] of handlers) {
      const start = controller.indexOf(startMarker);
      const end = controller.indexOf(endMarker, start + startMarker.length);
      const handler = controller.slice(start, end);
      expect(handler, `${startMarker} is registered`).toContain('reauthenticateOwner');
      expect(handler).toContain(passwordPath);
    }
  });
});
