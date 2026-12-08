// Vercel Serverless Function: POST /api/infinitepay/create-charge
// Generates a hosted InfinitePay checkout link with the exact package amount in centavos.
// Never falls back to the static free-amount link (https://link.infinitepay.io/<handle>).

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

const LEGACY_PLACEHOLDER_KEY_PREFIXES = [
  'inf_live_89a72b',
  'whsec_98214fa',
];

const INFINITEPAY_CHECKOUT_ENDPOINTS = [
  'https://api.checkout.infinitepay.io/links',
  'https://api.infinitepay.io/invoices/public/checkout/links',
] as const;

function headerValue(headers: ServerlessReq['headers'], name: string): string {
  const val = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(val)) return String(val[0] || '').trim();
  return typeof val === 'string' ? val.trim() : '';
}

function sanitizeKey(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/^Bearer\s+/i, '').trim();
  if (!cleaned) return '';
  if (LEGACY_PLACEHOLDER_KEY_PREFIXES.some((prefix) => cleaned.startsWith(prefix))) {
    return '';
  }
  return cleaned;
}

function sanitizeHandle(raw: unknown): string {
  const fallback =
    String((globalThis as any).process?.env?.INFINITEPAY_HANDLE || 'socialnetworks')
      .replace(/[$@]/g, '')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .trim() || 'socialnetworks';
  const cleaned = String(raw ?? '')
    .replace(/[$@]/g, '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .trim()
    .slice(0, 50);
  return cleaned.length >= 2 ? cleaned : fallback;
}

function parseAmountInCents(body: any): { amountCents: number; amountReais: number } | null {
  if (body?.amount_cents !== undefined && body?.amount_cents !== null) {
    const centsNum = Number(body.amount_cents);
    if (Number.isInteger(centsNum) && centsNum >= 100 && centsNum <= 5_000_000) {
      return { amountCents: centsNum, amountReais: Number((centsNum / 100).toFixed(2)) };
    }
  }

  const raw =
    typeof body?.amount === 'string'
      ? Number(body.amount.replace(',', '.').trim())
      : Number(body?.amount);

  if (!Number.isFinite(raw) || raw < 1 || raw > 50_000) {
    return null;
  }

  const cents = Math.round(raw * 100);
  if (!Number.isSafeInteger(cents) || cents < 100) return null;
  return { amountCents: cents, amountReais: Number((cents / 100).toFixed(2)) };
}

function isValidCheckoutUrl(rawUrl: unknown, handle: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    const isAllowed =
      (host.endsWith('.infinitepay.io') && host.length > '.infinitepay.io'.length) ||
      (host.endsWith('.infinitepay.com.br') && host.length > '.infinitepay.com.br'.length);
    if (!isAllowed) return false;
    const segments = parsed.pathname.split('/').map((s) => s.trim()).filter(Boolean);
    if (segments.length === 0) return false;
    const lencToken = (parsed.searchParams.get('lenc') || '').trim();
    const hasSignedToken = lencToken.length >= 10;
    if (host === 'link.infinitepay.io' && segments.length <= 1 && !hasSignedToken) return false;
    if (
      (host === 'checkout.infinitepay.io' || host === 'checkout.infinitepay.com.br') &&
      segments.length === 1 &&
      !hasSignedToken &&
      segments[0].toLowerCase() === handle.toLowerCase()
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function resolveTrustedOrigin(req: ServerlessReq): string {
  const env = (globalThis as any).process?.env || {};
  const proto = headerValue(req.headers, 'x-forwarded-proto') || 'https';
  const host = headerValue(req.headers, 'x-forwarded-host') || headerValue(req.headers, 'host');
  if (host && /^[a-zA-Z0-9.:-]+$/.test(host)) {
    return `${proto === 'http' ? 'http' : 'https'}://${host}`;
  }
  const appUrl = String(env.APP_URL || env.SITE_URL || '').trim().replace(/\/+$/, '');
  if (appUrl) return appUrl;
  const vercelUrl = String(env.VERCEL_URL || '').trim().replace(/\/+$/, '');
  if (vercelUrl) return `https://${vercelUrl}`;
  return 'https://socialnetworks.vercel.app';
}

async function requestInfinitePayLink(
  endpoint: string,
  payload: Record<string, unknown>,
  apiKey: string
): Promise<{
  ok: boolean;
  status: number;
  url: string;
  checkoutId: string;
  transactionId: string;
  errorText: string;
}> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (apiKey) {
    headers['X-Api-Key'] = apiKey;
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timeout);

    const rawText = await resp.text();
    let data: any = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      data = null;
    }

    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        url: '',
        checkoutId: '',
        transactionId: '',
        errorText: (data?.message || data?.error || rawText || `HTTP ${resp.status}`).toString().slice(0, 220),
      };
    }

    const candidateUrl = String(
      data?.url ||
        data?.checkout_url ||
        data?.payment_url ||
        data?.link ||
        data?.data?.url ||
        data?.data?.checkout_url ||
        data?.data?.payment_url ||
        ''
    ).trim();

    return {
      ok: true,
      status: resp.status,
      url: candidateUrl,
      checkoutId: String(data?.slug || data?.checkout_id || data?.id || data?.data?.id || ''),
      transactionId: String(
        data?.transaction_id || data?.order_nsu || data?.nsu || data?.data?.transaction_id || ''
      ),
      errorText: '',
    };
  } catch (err: any) {
    clearTimeout(timeout);
    return {
      ok: false,
      status: 0,
      url: '',
      checkoutId: '',
      transactionId: '',
      errorText: String(err?.message || 'Timeout na comunicação com a InfinitePay').slice(0, 180),
    };
  }
}

export default async function handler(req: ServerlessReq, res: ServerlessRes) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Método não permitido.' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ success: false, error: 'Corpo da requisição inválido.' });
    }
  }
  if (!body || typeof body !== 'object') {
    return res.status(400).json({ success: false, error: 'Dados do pedido são obrigatórios.' });
  }

  const parsedAmount = parseAmountInCents(body);
  if (!parsedAmount) {
    return res.status(400).json({
      success: false,
      error: 'Valor do pacote inválido. Não é possível abrir o checkout sem um valor exato.',
    });
  }

  const rawOrderId = String(body.order_id || body.order_nsu || body.external_id || '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 64);
  const orderId = rawOrderId || `INF-${Math.floor(100000 + Math.random() * 900000)}`;
  const cleanHandle = sanitizeHandle(body.handle);
  const cleanPackageName = String(body.package_name || 'Pacote de Engajamento Social')
    .trim()
    .slice(0, 120);
  const cleanServiceId = String(body.service_id || '101').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  const cleanPackageId = String(body.package_id || 'pkg').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  const cleanQuantity = Math.max(1, Math.min(10_000_000, Math.round(Number(body.quantity) || 1)));
  const cleanTarget = String(body.customer?.instagram || body.customer?.name || '')
    .trim()
    .slice(0, 200);
  const cleanPhone = String(body.customer?.whatsapp || body.customer?.phone || '')
    .replace(/\D/g, '')
    .slice(0, 15);

  const siteUrl = resolveTrustedOrigin(req);
  const redirectUrl = `${siteUrl}/sucesso?order_id=${encodeURIComponent(orderId)}`;
  const webhookUrl = siteUrl.startsWith('https://')
    ? `${siteUrl}/api/infinitepay/webhook`
    : undefined;

  const envApiKey = sanitizeKey((globalThis as any).process?.env?.INFINITEPAY_API_KEY);
  const reqApiKey = sanitizeKey(
    headerValue(req.headers, 'x-api-key') ||
      headerValue(req.headers, 'authorization') ||
      body.apiKey
  );
  const effectiveApiKey = envApiKey || reqApiKey;

  const fullPayload: Record<string, unknown> = {
    handle: cleanHandle,
    order_nsu: orderId,
    redirect_url: redirectUrl,
    ...(webhookUrl ? { webhook_url: webhookUrl } : {}),
    items: [
      {
        quantity: 1,
        price: parsedAmount.amountCents,
        description: cleanPackageName,
      },
    ],
    metadata: {
      order_id: orderId,
      service_id: cleanServiceId,
      package_id: cleanPackageId,
      package_name: cleanPackageName,
      target: cleanTarget,
      whatsapp: cleanPhone,
      quantity: cleanQuantity,
    },
  };

  const minimalPayload: Record<string, unknown> = {
    handle: cleanHandle,
    order_nsu: orderId,
    redirect_url: redirectUrl,
    ...(webhookUrl ? { webhook_url: webhookUrl } : {}),
    items: [
      {
        quantity: 1,
        price: parsedAmount.amountCents,
        description: cleanPackageName,
      },
    ],
  };

  let checkoutUrl = '';
  let checkoutId = '';
  let transactionId = '';
  let lastError = '';

  const keyAttempts = effectiveApiKey ? [effectiveApiKey, ''] : [''];

  outer: for (const endpoint of INFINITEPAY_CHECKOUT_ENDPOINTS) {
    for (const keyToUse of keyAttempts) {
      const attempt = await requestInfinitePayLink(endpoint, fullPayload, keyToUse);
      if (attempt.ok && isValidCheckoutUrl(attempt.url, cleanHandle)) {
        checkoutUrl = attempt.url;
        checkoutId = attempt.checkoutId;
        transactionId = attempt.transactionId;
        break outer;
      }

      lastError = attempt.errorText || `Status ${attempt.status}`;

      // If schema validator rejected optional metadata, retry once with strict minimal official schema
      if (attempt.status === 400 || attempt.status === 422) {
        const minAttempt = await requestInfinitePayLink(endpoint, minimalPayload, keyToUse);
        if (minAttempt.ok && isValidCheckoutUrl(minAttempt.url, cleanHandle)) {
          checkoutUrl = minAttempt.url;
          checkoutId = minAttempt.checkoutId;
          transactionId = minAttempt.transactionId;
          break outer;
        }
        lastError = minAttempt.errorText || lastError;
      }

      // Only retry without API key when an API key was rejected with 401/403
      if (keyToUse && attempt.status !== 401 && attempt.status !== 403) {
        break;
      }
    }
  }

  if (!checkoutUrl) {
    return res.status(502).json({
      success: false,
      code: 'CHECKOUT_LINK_FAILED',
      error:
        'Não foi possível gerar o link de pagamento com o valor exato do pacote na InfinitePay. Tente novamente em instantes ou chame o suporte no WhatsApp.',
      order_id: orderId,
      amount: parsedAmount.amountCents,
      amount_reais: parsedAmount.amountReais,
      reason: lastError || 'Resposta inválida da API de checkout.',
    });
  }

  return res.status(200).json({
    success: true,
    checkout_url: checkoutUrl,
    url: checkoutUrl,
    redirect_url: redirectUrl,
    checkout_id: checkoutId || orderId,
    transaction_id: transactionId || orderId,
    order_id: orderId,
    order_nsu: orderId,
    amount: parsedAmount.amountCents,
    amount_reais: parsedAmount.amountReais,
    handle: cleanHandle,
    service_id: cleanServiceId,
  });
}
