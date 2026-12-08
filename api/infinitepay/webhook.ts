// Vercel Serverless Function: POST|GET /api/infinitepay/webhook
// Processes InfinitePay payment confirmation callbacks and always returns valid JSON.
// Payment approval is kept strictly independent from Up Mídias (SMM) dispatch errors.

interface ServerlessReq {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  query?: Record<string, string | string[] | undefined>;
  body?: any;
}

interface ServerlessRes {
  status: (code: number) => ServerlessRes;
  json: (payload: unknown) => void;
  setHeader: (name: string, value: string) => void;
}

function headerValue(headers: ServerlessReq['headers'], name: string): string {
  const val = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(val)) return String(val[0] || '').trim();
  return typeof val === 'string' ? val.trim() : '';
}

function constantTimeEquals(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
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

  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({
      success: false,
      error: 'Método não permitido. Use POST ou GET.',
    });
  }

  try {
    const configuredSecret = String(
      (globalThis as any).process?.env?.INFINITEPAY_WEBHOOK_SECRET || ''
    ).trim();

    if (configuredSecret) {
      const supplied =
        headerValue(req.headers, 'x-webhook-secret') ||
        headerValue(req.headers, 'x-infinitepay-secret') ||
        headerValue(req.headers, 'authorization').replace(/^Bearer\s+/i, '').trim();

      if (!constantTimeEquals(supplied, configuredSecret)) {
        return res.status(401).json({
          success: false,
          error: 'Assinatura do webhook inválida ou ausente.',
        });
      }
    }

    const query = req.query || {};
    const payload = req.method === 'GET' ? query : parseBody(req.body);

    const orderId = String(
      payload.order_nsu ||
        payload.order_id ||
        payload.orderId ||
        payload.external_id ||
        payload.metadata?.order_id ||
        payload.data?.order_nsu ||
        payload.data?.order_id ||
        payload.invoice_slug ||
        query.order_nsu ||
        query.order_id ||
        ''
    )
      .trim()
      .slice(0, 80);

    const rawStatus = String(
      payload.status ||
        payload.event ||
        payload.data?.status ||
        payload.type ||
        query.status ||
        ''
    )
      .trim()
      .toLowerCase();

    const isApproved =
      rawStatus === 'approved' ||
      rawStatus === 'paid' ||
      rawStatus === 'pix.received' ||
      rawStatus === 'completed' ||
      rawStatus.includes('paid') ||
      rawStatus.includes('approved') ||
      payload.paid === true;

    const isFailed =
      rawStatus === 'canceled' ||
      rawStatus === 'cancelled' ||
      rawStatus === 'refused' ||
      rawStatus === 'failed' ||
      rawStatus === 'expired';

    const statusPagamento = isApproved ? 'Aprovado' : isFailed ? 'Recusado' : 'Pendente';

    return res.status(200).json({
      success: true,
      received: true,
      order_id: orderId || null,
      status_pagamento: statusPagamento,
      paid: isApproved,
      raw_status: rawStatus || 'received',
      message: isApproved
        ? 'Webhook processado: pagamento Pix aprovado.'
        : isFailed
        ? 'Webhook processado: pagamento recusado/cancelado.'
        : 'Webhook recebido e registrado.',
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: `Erro ao processar webhook: ${String(err?.message || 'falha inesperada').slice(0, 180)}`,
    });
  }
}
