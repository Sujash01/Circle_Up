import type { DropDetail, DropDraft, DropOverview, DropPublish, DropSchedule } from '@circleup/shared';
import { normalizeApiError } from '@/services/apiClient';
import { productService } from '@/services/productService';
import { adminClient } from './adminApi';

async function request<T>(operation: Promise<{ data: { data: T } }>): Promise<T> {
  try {
    return (await operation).data.data;
  } catch (error) {
    throw normalizeApiError(error);
  }
}

export const dropApi = {
  overview: () => request<DropOverview>(adminClient.get('/drops')),
  detail: (id: string) => request<DropDetail>(adminClient.get(`/drops/${id}`)),
  save: (draft: DropDraft, existing?: { id: string; version: number }) => request<{ id: string }>(
    existing
      ? adminClient.put(`/drops/${existing.id}`, { ...draft, version: existing.version })
      : adminClient.post('/drops', draft),
  ),
  delete: (id: string, version: number) => request<{ id: string }>(adminClient.delete(`/drops/${id}`, { data: { version } })),
  schedule: (id: string, schedule: DropSchedule) => request<{ id: string }>(adminClient.post(`/drops/${id}/schedule`, schedule)),
  unschedule: (id: string, version: number) => request<{ id: string }>(adminClient.post(`/drops/${id}/unschedule`, { version })),
  releaseProduct: (id: string) => request<{ id: string }>(adminClient.post(`/products/${encodeURIComponent(id)}/release-staging`)),
  async publish(id: string, publication: DropPublish) {
    await request(adminClient.post(`/drops/${id}/publish`, publication));
    void productService.refreshAfterDropPublication();
  },
};
