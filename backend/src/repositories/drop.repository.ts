import type { DropDraft } from '@circleup/shared';
import { getSupabaseAdminClient } from '../services/supabase.service.js';

type Change = {
  action: 'create' | 'update' | 'delete' | 'publish' | 'schedule' | 'unschedule';
  id?: string;
  version?: number;
  payload?: DropDraft;
  expectedActiveId?: string | null;
  scheduledAt?: string;
};

export const dropRepository = {
  async list() {
    const client = getSupabaseAdminClient();
    const drops = [];
    const size = 100;
    for (let offset = 0; ; offset += size) {
      const { data, error } = await client.from('drops').select('*')
        .order('created_at', { ascending: false }).order('id').range(offset, offset + size - 1);
      if (error) throw error;
      drops.push(...data);
      if (data.length < size) return drops;
    }
  },

  detail(id: string) {
    return getSupabaseAdminClient().from('drops')
      .select('*, drop_products(position, staged, product_id, product:products(*))')
      .eq('id', id).maybeSingle();
  },

  change(change: Change) {
    return getSupabaseAdminClient().rpc('change_drop', {
      p_action: change.action,
      p_id: change.id ?? null,
      p_version: change.version ?? null,
      p_payload: change.payload ?? null,
      p_expected_active: change.expectedActiveId ?? null,
      p_scheduled_at: change.scheduledAt ?? null,
    });
  },

  releaseProduct(id: string) {
    return getSupabaseAdminClient().rpc('release_drop_product', { p_product_id: id });
  },

  active() {
    return getSupabaseAdminClient().rpc('read_active_drop');
  },

  activeId() {
    return getSupabaseAdminClient().from('drops').select('id').eq('status', 'ACTIVE').maybeSingle();
  },

  scheduler() {
    return getSupabaseAdminClient().rpc('drop_scheduler_available');
  },
};
