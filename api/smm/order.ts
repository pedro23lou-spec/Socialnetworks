// Vercel Serverless Function: POST /api/smm/order
// Proxies manual "Reenviar" order dispatch to Up Mídias (SMM v2 API).
// Always returns valid JSON and enforces strict HTTPS public-host validation.

interface ServerlessReq {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: any;
}

interface ServerlessRes {
  status: (code: number) => ServerlessRes;
  json: (payload: unknown) => void;
  setHeader: (name: string, value: string) => void;
}

function sanitizeSnippet(raw: string, maxLen = 160): string {
  const cleaned = String(raw || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen).trim()}…`;
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().trim();
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === 'ip6-localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost') ||
    host.includes(':') ||
    host.startsWith('[')
  ) {
    return true;
  }

  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  }
  return false;
}

function validateHttpsUrl(raw: unknown): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.length > 300) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (isPrivateOrBlockedHost(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function parseBody(rawBody: any): Record<string, any> {
  if (!rawBody) return {};
  if (typeof rawBody === 'string') {
    try {
      const parsed = JSON.parse(rawBody);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof rawBody === 'object' ? rawBody : {};
}

export default async function handler(req: ServerlessReq, res: ServerlessRes) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    return res.status(200).json({ ok: true });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      error: 'Método não permitido. Use POST.',
    });
  }

  const body = parseBody(req.body);
  const envKey = String((globalThis as any).process?.env?.UPMIDIAS_API_KEY || '').trim();
  const envUrl = String((globalThis as any).process?.env?.UPMIDIAS_API_URL || '').trim();

  const rawApiUrl = String(body.apiUrl || envUrl || 'https://upmidiass.net/api/v2').trim();
  const apiKey = String(body.apiKey || envKey || '').trim().slice(0, 256);
  const service = String(body.service || '').trim().slice(0, 32);
  const link = String(body.link || '').trim().slice(0, 500);
  const quantity = Number(body.quantity || 0);

  if (!apiKey) {
    return res.status(400).json({
      success: false,
      error: 'Chave API Up Mídias não configurada. Adicione a chave em Configurações.',
    });
  }

  const safeApiUrl = validateHttpsUrl(rawApiUrl);
  if (!safeApiUrl) {
    return res.status(400).json({
      success: false,
      error: 'URL da API Up Mídias inválida. Informe um endereço HTTPS público válido.',
    });
  }

  if (!service || !link || !Number.isFinite(quantity) || quantity <= 0 || quantity > 10_000_000) {
    return res.status(400).json({
      success: false,
      error: 'Parâmetros inválidos para envio ao fornecedor (service, link, quantity).',
    });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  try {
    const formData = new URLSearchParams();
    formData.append('key', apiKey);
    formData.append('action', 'add');
    formData.append('service', service);
    formData.append('link', link);
    formData.append('quantity', String(Math.round(quantity)));

    const smmRes = await fetch(safeApiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'SocialNetworksSMMClient/1.0',
      },
      body: formData.toString(),
      signal: controller.signal,
    });

    const rawText = await smmRes.text();
    let data: any = null;
    try {
      data = rawText.trim() ? JSON.parse(rawText) : null;
    } catch {
      data = null;
    }

    if (!data) {
      const snippet = sanitizeSnippet(rawText, 140) || smmRes.statusText || 'resposta vazia';
      return res.status(502).json({
        success: false,
        error: `Up Mídias retornou resposta não-JSON (HTTP ${smmRes.status}): "${snippet}"`,
        raw: { httpStatus: smmRes.status, snippet },
      });
    }

    if (!smmRes.ok || data.error || !data.order) {
      return res.status(400).json({
        success: false,
        error: String(data.error || data.message || `Pedido recusado pela Up Mídias (HTTP ${smmRes.status}).`).slice(0, 400),
        raw: data,
      });
    }

    return res.status(200).json({
      success: true,
      order: data.order,
      raw: data,
    });
  } catch (err: any) {
    const isTimeout = err?.name === 'AbortError';
    return res.status(502).json({
      success: false,
      error: isTimeout
        ? 'Tempo limite excedido ao comunicar com a Up Mídias (timeout 12s).'
        : `Erro ao disparar pedido SMM: ${String(err?.message || 'falha de rede').slice(0, 200)}`,
    });
  } finally {
    clearTimeout(timeout);
  }
}
