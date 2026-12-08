import { InfinitePayConfig, SmmConfig, WhatsAppConfig } from '../types';
import { safeParseJsonResponse } from '../utils/safeFetchJson';
import { getAdminAuthHeaders } from './adminAuthService';

export const WHATSAPP_CONFIG_KEY = 'social_networks_whatsapp_config_v1';

export const DEFAULT_WHATSAPP_CONFIG: WhatsAppConfig = {
  number: '5541991945636',
  message: 'Olá! Vim pelo site Social Networks e preciso de suporte.',
};

export type BackendStorageDriver = 'postgres' | 'supabase' | 'local' | 'ephemeral';

export interface FullServerSettings {
  smm: SmmConfig;
  infinitepay: InfinitePayConfig;
  whatsapp: WhatsAppConfig;
  updatedAt?: string;
}

export function getSavedWhatsAppConfig(): WhatsAppConfig {
  try {
    const raw = localStorage.getItem(WHATSAPP_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const digits = String(parsed.number || '').replace(/\D/g, '');
        return {
          number: digits.length >= 10 ? digits : DEFAULT_WHATSAPP_CONFIG.number,
          message:
            typeof parsed.message === 'string' && parsed.message.trim()
              ? parsed.message.trim()
              : DEFAULT_WHATSAPP_CONFIG.message,
        };
      }
    }
  } catch {
    // ignore
  }
  return DEFAULT_WHATSAPP_CONFIG;
}

export function saveWhatsAppConfigLocal(config: WhatsAppConfig): void {
  try {
    localStorage.setItem(WHATSAPP_CONFIG_KEY, JSON.stringify(config));
  } catch {
    // ignore
  }
}

/**
 * Fetches ONLY non-secret public storefront settings (WhatsApp number/message & InfinitePay handle).
 */
export async function fetchPublicStoreSettings(): Promise<{
  whatsapp: WhatsAppConfig;
  infinitepayHandle?: string;
  merchantName?: string;
} | null> {
  try {
    const res = await fetch('/api/settings?scope=public', {
      headers: { Accept: 'application/json' },
    });
    const parsed = await safeParseJsonResponse(res);
    if (!parsed.ok || !parsed.data?.success) return null;

    const wa: WhatsAppConfig = {
      number:
        String(parsed.data.whatsapp?.number || '').replace(/\D/g, '') ||
        DEFAULT_WHATSAPP_CONFIG.number,
      message:
        String(parsed.data.whatsapp?.message || '').trim() ||
        DEFAULT_WHATSAPP_CONFIG.message,
    };
    saveWhatsAppConfigLocal(wa);

    return {
      whatsapp: wa,
      infinitepayHandle: parsed.data.infinitepay?.handle || undefined,
      merchantName: parsed.data.infinitepay?.merchantName || undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Loads full Social ADM settings from the backend database (requires authenticated Bearer token).
 */
export async function fetchAdminSettingsFromServer(): Promise<{
  success: boolean;
  requiresReauth?: boolean;
  settings?: FullServerSettings;
  storageDriver?: BackendStorageDriver;
  error?: string;
}> {
  try {
    const res = await fetch('/api/settings', {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...getAdminAuthHeaders(),
      },
    });
    const parsed = await safeParseJsonResponse(res);
    if (parsed.status === 401) {
      return {
        success: false,
        requiresReauth: true,
        error: parsed.data?.error || 'Sessão expirada. Faça login novamente.',
      };
    }
    if (!parsed.ok || !parsed.data?.success || !parsed.data?.settings) {
      return {
        success: false,
        error: parsed.data?.error || parsed.errorMessage || 'Falha ao carregar configurações.',
      };
    }

    if (parsed.data.settings.whatsapp) {
      saveWhatsAppConfigLocal(parsed.data.settings.whatsapp);
    }

    return {
      success: true,
      settings: parsed.data.settings,
      storageDriver: parsed.data.storageDriver,
    };
  } catch (err: any) {
    return {
      success: false,
      error: `Erro de conexão ao carregar configurações: ${err?.message || 'falha de rede'}`,
    };
  }
}

/**
 * Persists partial or full Social ADM settings to the backend database.
 */
export async function saveAdminSettingsToServer(patch: {
  smm?: Partial<SmmConfig>;
  infinitepay?: Partial<InfinitePayConfig>;
  whatsapp?: Partial<WhatsAppConfig>;
}): Promise<{
  success: boolean;
  requiresReauth?: boolean;
  settings?: FullServerSettings;
  storageDriver?: BackendStorageDriver;
  error?: string;
}> {
  if (patch.whatsapp?.number && patch.whatsapp?.message !== undefined) {
    saveWhatsAppConfigLocal({
      number: patch.whatsapp.number,
      message: patch.whatsapp.message,
    });
  }

  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...getAdminAuthHeaders(),
      },
      body: JSON.stringify(patch),
    });

    const parsed = await safeParseJsonResponse(res);
    if (parsed.status === 401) {
      return {
        success: false,
        requiresReauth: true,
        error: parsed.data?.error || 'Sessão expirada. Faça login novamente em /adm.',
      };
    }
    if (!parsed.ok || !parsed.data?.success) {
      return {
        success: false,
        error:
          parsed.data?.error ||
          parsed.errorMessage ||
          'Não foi possível salvar as configurações no banco de dados.',
      };
    }

    if (parsed.data.settings?.whatsapp) {
      saveWhatsAppConfigLocal(parsed.data.settings.whatsapp);
    }

    return {
      success: true,
      settings: parsed.data.settings,
      storageDriver: parsed.data.storageDriver,
    };
  } catch (err: any) {
    return {
      success: false,
      error: `Erro de conexão ao salvar configurações: ${err?.message || 'falha de rede'}`,
    };
  }
}
