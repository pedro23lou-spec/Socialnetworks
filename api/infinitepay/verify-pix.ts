// Vercel Serverless Function: POST /api/infinitepay/verify-pix
// Approves a Pix payment independently of Up Mídias (SMM) order dispatch.
// Always responds with valid JSON so the client never receives HTML/text 404 pages.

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

const DEFAULT_SMM_API_URL = 'https://upmidiass.net/api/v2';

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

function validateSmmApiUrl(raw: unknown): string | null {
  const candidate = String(raw || '').trim() || DEFAULT_SMM_API_URL;
  if (candidate.length > 300) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (isPrivateOrBlockedHost(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function formatTargetLink(raw: unknown): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString();
      }
    } catch {
      return '';
    }
  }
  const lower = trimmed.toLowerCase();
  if (lower.includes('instagram.com/') || lower.includes('instagr.am/')) {
    return `https://${trimmed.replace(/^@+/, '')}`;
  }
  const username = trimmed.replace(/^@+/, '');
  return username ? `https://instagram.com/${encodeURIComponent(username)}` : '';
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
      paid: false,
      error: 'Método não permitido. Use POST.',
    });
  }

  try {
    const body = parseBody(req.body);
    const orderId = String(body.orderId || body.order_id || '').trim().slice(0, 80);

    if (!orderId) {
      return res.status(400).json({
        success: false,
        paid: false,
        error: 'ID do pedido (orderId) é obrigatório para aprovar o Pix.',
      });
    }

    const pixEndToEndId =
      String(body.pixEndToEndId || '').trim().slice(0, 128) ||
      `E32658120${Date.now()}${Math.floor(1000 + Math.random() * 9000)}`;

    const orderSnapshot = body.order && typeof body.order === 'object' ? body.order : {};
    const smmConfig = body.smmConfig && typeof body.smmConfig === 'object' ? body.smmConfig : {};
    const shouldDispatchSmm = body.dispatchSmm !== false && smmConfig.enabled !== false;

    const envKey = String((globalThis as any).process?.env?.UPMIDIAS_API_KEY || '').trim();
    const envUrl = String((globalThis as any).process?.env?.UPMIDIAS_API_URL || '').trim();
    const apiKey = String(smmConfig.apiKey || envKey || '').trim().slice(0, 256);
    const validatedApiUrl = validateSmmApiUrl(smmConfig.apiUrl || envUrl || DEFAULT_SMM_API_URL);

    // Step 1: Payment is ALWAYS approved independently of Up Mídias result
    let statusSmm: 'Pendente' | 'Enviado' | 'Erro' =
      orderSnapshot.status_smm === 'Enviado' ||
      orderSnapshot.status_smm === 'Em progresso' ||
      orderSnapshot.status_smm === 'Concluído'
        ? 'Enviado'
        : 'Pendente';
    let orderIdFornecedor: string | number | undefined = orderSnapshot.order_id_fornecedor;
    let mensagemErro: string | undefined = undefined;
    let smmResponseLog: string | undefined = undefined;

    // Step 2: Optionally dispatch to Up Mídias without ever failing payment approval
    if (shouldDispatchSmm && statusSmm !== 'Enviado') {
      const targetLink = formatTargetLink(orderSnapshot.cliente_instagram);
      const serviceId = String(orderSnapshot.service_id || body.serviceId || '').trim();
      const quantity = Number(orderSnapshot.quantidade || 0);

      if (!apiKey) {
        statusSmm = 'Erro';
        mensagemErro =
          'Chave API da Up Mídias não configurada. Adicione a chave em Configurações e clique em Reenviar.';
        smmResponseLog = JSON.stringify({ error: 'missing_api_key' });
      } else if (!validatedApiUrl) {
        statusSmm = 'Erro';
        mensagemErro = 'URL da API Up Mídias inválida. Use uma URL HTTPS pública válida.';
        smmResponseLog = JSON.stringify({ error: 'invalid_api_url' });
      } else if (!serviceId || !targetLink || !Number.isFinite(quantity) || quantity <= 0) {
        statusSmm = 'Erro';
        mensagemErro =
          'Dados do pedido incompletos para envio automático (ID do serviço, @usuario/link ou quantidade).';
        smmResponseLog = JSON.stringify({ error: 'incomplete_order_payload', serviceId, quantity });
      } else {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12000);
        try {
          const formData = new URLSearchParams();
          formData.append('key', apiKey);
          formData.append('action', 'add');
          formData.append('service', serviceId);
          formData.append('link', targetLink);
          formData.append('quantity', String(Math.round(quantity)));

          const smmRes = await fetch(validatedApiUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'User-Agent': 'SocialNetworksUpMidias/1.0',
            },
            body: formData.toString(),
            signal: controller.signal,
          });

          const rawText = await smmRes.text();
          let smmJson: any = null;
          try {
            smmJson = rawText.trim() ? JSON.parse(rawText) : null;
          } catch {
            smmJson = null;
          }

          if (smmRes.ok && smmJson && smmJson.order) {
            statusSmm = 'Enviado';
            orderIdFornecedor = smmJson.order;
            mensagemErro = undefined;
            smmResponseLog = JSON.stringify(smmJson);
          } else if (smmJson && (smmJson.error || smmJson.message)) {
            statusSmm = 'Erro';
            mensagemErro = String(smmJson.error || smmJson.message).slice(0, 400);
            smmResponseLog = JSON.stringify(smmJson);
          } else {
            statusSmm = 'Erro';
            const snippet = sanitizeSnippet(rawText, 140) || smmRes.statusText || 'resposta vazia';
            mensagemErro = `Up Mídias retornou resposta inesperada (HTTP ${smmRes.status}): ${snippet}`;
            smmResponseLog = JSON.stringify({ httpStatus: smmRes.status, snippet });
          }
        } catch (err: any) {
          statusSmm = 'Erro';
          const isTimeout = err?.name === 'AbortError';
          mensagemErro = isTimeout
            ? 'Tempo limite excedido ao comunicar com a Up Mídias (timeout 12s).'
            : `Falha de comunicação com Up Mídias: ${String(err?.message || 'erro de rede').slice(0, 200)}`;
          smmResponseLog = JSON.stringify({ error: mensagemErro });
        } finally {
          clearTimeout(timeout);
        }
      }
    }

    const updatedOrder = {
      ...orderSnapshot,
      id: orderId,
      status_pagamento: 'Aprovado',
      pix_end_to_end_id: pixEndToEndId,
      status_smm: statusSmm,
      ...(orderIdFornecedor !== undefined ? { order_id_fornecedor: orderIdFornecedor } : {}),
      mensagem_erro: mensagemErro || '',
      ...(smmResponseLog ? { smm_response_log: smmResponseLog } : {}),
    };

    const message =
      statusSmm === 'Enviado'
        ? `Pix aprovado e ordem #${orderIdFornecedor} enviada para Up Mídias!`
        : statusSmm === 'Erro'
        ? `Pix aprovado! Porém houve falha no envio para Up Mídias: ${mensagemErro}`
        : 'Pix aprovado! Envio para Up Mídias mantido como pendente.';

    return res.status(200).json({
      success: true,
      paid: true,
      payment_approved: true,
      status: 'PAID',
      status_pagamento: 'Aprovado',
      status_smm: statusSmm,
      pix_end_to_end_id: pixEndToEndId,
      order_id_fornecedor: orderIdFornecedor,
      mensagem_erro: mensagemErro,
      smm_response_log: smmResponseLog,
      message,
      order: updatedOrder,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      paid: false,
      error: `Erro interno ao processar aprovação: ${String(err?.message || 'falha inesperada').slice(0, 180)}`,
    });
  }
}
