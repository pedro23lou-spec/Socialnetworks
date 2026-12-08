export interface SafeJsonResult<T = any> {
  ok: boolean;
  status: number;
  statusText: string;
  isJson: boolean;
  data: T | null;
  rawText: string;
  snippet: string;
  errorMessage: string;
}

/**
 * Strips script/style blocks and HTML tags, collapses whitespace, and limits length
 * so unexpected HTML/plain-text error pages (e.g. Vercel 404 or proxy HTML) render
 * cleanly in alerts/toasts without throwing JSON parse exceptions.
 */
export function sanitizeTextSnippet(raw: string, maxLen = 140): string {
  if (!raw) return '';
  const withoutBlocks = raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ');
  const stripped = withoutBlocks
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (stripped.length <= maxLen) return stripped;
  return `${stripped.slice(0, maxLen).trim()}…`;
}

/**
 * Reads Response.text() first and attempts JSON.parse safely.
 * Never throws `SyntaxError: Unexpected token ... is not valid JSON`.
 */
export async function safeParseJsonResponse<T = any>(
  res: Response
): Promise<SafeJsonResult<T>> {
  let rawText = '';
  try {
    rawText = await res.text();
  } catch (err: any) {
    return {
      ok: false,
      status: res.status,
      statusText: res.statusText || '',
      isJson: false,
      data: null,
      rawText: '',
      snippet: '',
      errorMessage: `Falha ao ler resposta do servidor (HTTP ${res.status}): ${err?.message || 'erro desconhecido'}`,
    };
  }

  const trimmed = rawText.trim();
  let data: T | null = null;
  let isJson = false;

  if (trimmed.length > 0) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === 'object') {
        data = parsed as T;
        isJson = true;
      }
    } catch {
      isJson = false;
    }
  }

  const snippet = sanitizeTextSnippet(trimmed, 140);

  let errorMessage = '';
  if (!isJson) {
    const detail = snippet || res.statusText || 'resposta vazia ou HTML';
    errorMessage =
      res.status === 404
        ? `Rota de API não encontrada (HTTP 404): "${detail}"`
        : `Resposta não-JSON do servidor (HTTP ${res.status}): "${detail}"`;
  } else if (!res.ok) {
    const record = data as Record<string, unknown>;
    const serverMsg =
      (typeof record?.error === 'string' && record.error.trim()) ||
      (typeof record?.message === 'string' && record.message.trim()) ||
      '';
    errorMessage = serverMsg
      ? `${serverMsg} (HTTP ${res.status})`
      : `Erro do servidor (HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}).`;
  }

  return {
    ok: res.ok && isJson,
    status: res.status,
    statusText: res.statusText || '',
    isJson,
    data,
    rawText,
    snippet,
    errorMessage,
  };
}
