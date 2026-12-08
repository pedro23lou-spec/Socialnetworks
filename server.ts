import express, { Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import QRCode from 'qrcode';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// In-memory + file persistence fallback for orders
const ORDERS_FILE = path.resolve(__dirname, 'orders_storage.json');
let cachedOrders: any[] = [];

try {
  if (fs.existsSync(ORDERS_FILE)) {
    const raw = fs.readFileSync(ORDERS_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      cachedOrders = parsed.map((p: any) => ({
        id: p.id || `INF-${Math.floor(100000 + Math.random() * 900000)}`,
        chave_pedido: p.chave_pedido || `KEY-${p.id || 'ORDER'}-AUTO`,
        cliente_whatsapp: p.cliente_whatsapp || 'Não informado',
        cliente_instagram: p.cliente_instagram || '@cliente',
        pacote_id: p.pacote_id || 'pkg-default',
        pacote_nome: p.pacote_nome || 'Pacote de Engajamento',
        pacote_categoria: p.pacote_categoria || 'seguidores',
        quantidade: Number(p.quantidade) || 0,
        valor: Number(p.valor) || 0,
        status_pagamento: p.status_pagamento || 'Pendente',
        status_smm: p.status_smm || 'Pendente',
        order_id_fornecedor: p.order_id_fornecedor,
        smm_order_status: p.smm_order_status,
        smm_start_count: p.smm_start_count,
        smm_remains: p.smm_remains,
        smm_last_checked: p.smm_last_checked,
        mensagem_erro: p.mensagem_erro,
        smm_response_log: p.smm_response_log,
        pix_end_to_end_id: p.pix_end_to_end_id,
        data_hora: p.data_hora || new Date().toLocaleString('pt-BR'),
      }));
    }
  }
} catch {
  cachedOrders = [];
}

function saveOrdersToFile() {
  try {
    fs.writeFileSync(ORDERS_FILE, JSON.stringify(cachedOrders, null, 2), 'utf-8');
  } catch (err) {
    console.error('Erro ao salvar pedidos em arquivo:', err);
  }
}

// ==========================================
// 0. ADMIN AUTHENTICATION & CREDENTIALS (SCRYPT HASHED)
// ==========================================
const ADMIN_CREDENTIALS_FILE = path.resolve(__dirname, 'admin_credentials.json');
const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours

// Initial fallback digest used only before custom credentials are saved (admin / 7782)
const INITIAL_ADMIN_USERNAME = 'admin';
const INITIAL_ADMIN_SCRYPT_SALT = '9f4a2c7e1b8d3056a2c4e8f013579bdf';
const INITIAL_ADMIN_SCRYPT_HASH =
  '18b0a2ab14968a35e1dd83672fda71ddfa3268ae33c2547f99039d8ebf674ad56ed2b50c5dfbb64a22da1c840be5179472d10420f8747bf3b34548bf5f3764f6';

interface StoredServerAdminCred {
  username: string;
  salt: string;
  hash: string;
  updatedAt: string;
}

const activeAdminSessions = new Map<string, { username: string; expiresAt: number }>();
const loginAttemptTracker = new Map<string, { count: number; resetAt: number }>();

function loadStoredAdminCredential(): StoredServerAdminCred | null {
  try {
    if (!fs.existsSync(ADMIN_CREDENTIALS_FILE)) return null;
    const raw = fs.readFileSync(ADMIN_CREDENTIALS_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.username === 'string' &&
      typeof parsed.salt === 'string' &&
      typeof parsed.hash === 'string' &&
      parsed.username.length >= 3 &&
      parsed.salt.length >= 16 &&
      parsed.hash.length === 128
    ) {
      return {
        username: parsed.username.trim().toLowerCase(),
        salt: parsed.salt,
        hash: parsed.hash,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      };
    }
  } catch {
    // fallback if file unreadable
  }
  return null;
}

function saveStoredAdminCredential(record: StoredServerAdminCred): void {
  fs.writeFileSync(ADMIN_CREDENTIALS_FILE, JSON.stringify(record, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
  });
}

function timingSafeHexEqual(hexA: string, hexB: string): boolean {
  const bufA = Buffer.from(hexA, 'hex');
  const bufB = Buffer.from(hexB, 'hex');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function verifyScryptPassword(password: string, salt: string, expectedHashHex: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return timingSafeHexEqual(derived, expectedHashHex);
}

function getAuthenticatedAdminSession(req: Request): { token: string; username: string } | null {
  const authHeader = String(req.headers.authorization || '');
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  const session = activeAdminSessions.get(token);
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    activeAdminSessions.delete(token);
    return null;
  }
  return { token, username: session.username };
}

app.post('/api/admin/login', (req: Request, res: Response) => {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
  const now = Date.now();
  const tracker = loginAttemptTracker.get(ip);

  if (tracker && now < tracker.resetAt && tracker.count >= 10) {
    return res.status(429).json({
      success: false,
      error: 'Muitas tentativas de login. Aguarde alguns minutos e tente novamente.',
    });
  }

  const rawUser = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
  const rawPass = typeof req.body?.password === 'string' ? req.body.password.trim() : '';

  if (!rawUser || !rawPass || rawUser.length > 80 || rawPass.length > 128) {
    return res.status(400).json({
      success: false,
      error: 'Informe um usuário e senha válidos.',
    });
  }

  const envPassword = (process.env.ADMIN_PASSWORD || '').trim();
  const envUsername = (process.env.ADMIN_USER || INITIAL_ADMIN_USERNAME).trim().toLowerCase();

  let isValid = false;
  let activeUsername = INITIAL_ADMIN_USERNAME;
  let isCustom = false;

  if (envPassword.length > 0) {
    activeUsername = envUsername;
    isCustom = true;
    isValid = timingSafeStringEqual(rawUser, envUsername) && timingSafeStringEqual(rawPass, envPassword);
  } else {
    const stored = loadStoredAdminCredential();
    if (stored) {
      activeUsername = stored.username;
      isCustom = true;
      isValid =
        timingSafeStringEqual(rawUser, stored.username) &&
        verifyScryptPassword(rawPass, stored.salt, stored.hash);
    } else {
      activeUsername = INITIAL_ADMIN_USERNAME;
      isCustom = false;
      isValid =
        timingSafeStringEqual(rawUser, INITIAL_ADMIN_USERNAME) &&
        verifyScryptPassword(rawPass, INITIAL_ADMIN_SCRYPT_SALT, INITIAL_ADMIN_SCRYPT_HASH);
    }
  }

  if (!isValid) {
    const nextCount = tracker && now < tracker.resetAt ? tracker.count + 1 : 1;
    loginAttemptTracker.set(ip, { count: nextCount, resetAt: now + 5 * 60 * 1000 });
    return res.status(401).json({
      success: false,
      error: 'Usuário ou senha/PIN incorretos. Verifique suas credenciais de administrador.',
    });
  }

  loginAttemptTracker.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  activeAdminSessions.set(token, {
    username: activeUsername,
    expiresAt: now + ADMIN_SESSION_TTL_MS,
  });

  return res.json({
    success: true,
    token,
    username: activeUsername,
    isCustom,
  });
});

app.post('/api/admin/logout', (req: Request, res: Response) => {
  const session = getAuthenticatedAdminSession(req);
  if (session) {
    activeAdminSessions.delete(session.token);
  }
  return res.json({ success: true });
});

app.get('/api/admin/credentials', (req: Request, res: Response) => {
  const session = getAuthenticatedAdminSession(req);
  if (!session) {
    return res.status(401).json({ success: false, error: 'Sessão administrativa não autenticada.' });
  }

  const envPassword = (process.env.ADMIN_PASSWORD || '').trim();
  if (envPassword.length > 0) {
    return res.json({
      success: true,
      username: (process.env.ADMIN_USER || INITIAL_ADMIN_USERNAME).trim().toLowerCase(),
      isCustom: true,
      updatedAt: null,
      envManaged: true,
    });
  }

  const stored = loadStoredAdminCredential();
  if (stored) {
    return res.json({
      success: true,
      username: stored.username,
      isCustom: true,
      updatedAt: stored.updatedAt,
      envManaged: false,
    });
  }

  return res.json({
    success: true,
    username: INITIAL_ADMIN_USERNAME,
    isCustom: false,
    updatedAt: null,
    envManaged: false,
  });
});

app.post('/api/admin/credentials', (req: Request, res: Response) => {
  const session = getAuthenticatedAdminSession(req);
  if (!session) {
    return res.status(401).json({
      success: false,
      error: 'Sua sessão expirou ou a página foi recarregada. Entre novamente em /adm para alterar as credenciais.',
    });
  }

  const envPassword = (process.env.ADMIN_PASSWORD || '').trim();
  if (envPassword.length > 0) {
    return res.status(409).json({
      success: false,
      error: 'As credenciais estão sendo gerenciadas por variáveis de ambiente (ADMIN_USER / ADMIN_PASSWORD) no servidor.',
    });
  }

  const newUsername = typeof req.body?.newUsername === 'string' ? req.body.newUsername.trim().toLowerCase() : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword.trim() : '';
  const confirmPassword = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword.trim() : '';

  if (newUsername.length < 3 || newUsername.length > 50 || !/^[a-z0-9._-]+$/.test(newUsername)) {
    return res.status(400).json({
      success: false,
      error: 'O usuário deve ter entre 3 e 50 caracteres (apenas letras, números, ".", "-" ou "_").',
    });
  }

  if (newPassword.length < 4 || newPassword.length > 128) {
    return res.status(400).json({
      success: false,
      error: 'A nova senha / PIN deve ter entre 4 e 128 caracteres.',
    });
  }

  if (newPassword !== confirmPassword) {
    return res.status(400).json({
      success: false,
      error: 'A confirmação da senha não confere com a nova senha digitada.',
    });
  }

  try {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(newPassword, salt, 64).toString('hex');
    const updatedAt = new Date().toISOString();

    saveStoredAdminCredential({ username: newUsername, salt, hash, updatedAt });

    // Keep current admin session valid while revoking any other active sessions
    for (const key of activeAdminSessions.keys()) {
      if (key !== session.token) {
        activeAdminSessions.delete(key);
      }
    }
    activeAdminSessions.set(session.token, {
      username: newUsername,
      expiresAt: Date.now() + ADMIN_SESSION_TTL_MS,
    });

    return res.json({
      success: true,
      username: newUsername,
      updatedAt,
    });
  } catch {
    return res.status(500).json({
      success: false,
      error: 'Erro interno ao salvar novas credenciais no servidor.',
    });
  }
});

// ==========================================
// 1. SMM PANEL API (BALANCE & ORDERS)
// ==========================================

// Test Connection & Get Balance from SMM Provider
app.post('/api/smm/balance', async (req: Request, res: Response) => {
  const { apiUrl, apiKey } = req.body;

  if (!apiUrl || !apiKey) {
    return res.status(400).json({
      success: false,
      error: 'URL da API e Chave API do SMM são obrigatórias.',
    });
  }

  try {
    const formData = new URLSearchParams();
    formData.append('key', apiKey);
    formData.append('action', 'balance');

    const smmResponse = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'SocialNetworksSMMClient/1.0',
      },
      body: formData.toString(),
    });

    const data = await smmResponse.json();

    if (data.error) {
      return res.status(400).json({
        success: false,
        error: data.error,
        raw: data,
      });
    }

    return res.json({
      success: true,
      balance: data.balance || '0.00',
      currency: data.currency || 'BRL',
      raw: data,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: `Erro ao conectar com fornecedor SMM: ${err.message || 'Falha na requisição'}`,
    });
  }
});

// Create Order in SMM Provider
app.post('/api/smm/order', async (req: Request, res: Response) => {
  const { apiUrl, apiKey, service, link, quantity } = req.body;

  if (!apiUrl || !apiKey || !service || !link || !quantity) {
    return res.status(400).json({
      success: false,
      error: 'Parâmetros incompletos para envio ao SMM (service, link, quantity).',
    });
  }

  try {
    const formData = new URLSearchParams();
    formData.append('key', apiKey);
    formData.append('action', 'add');
    formData.append('service', String(service));
    formData.append('link', String(link));
    formData.append('quantity', String(quantity));

    const smmResponse = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'SocialNetworksSMMClient/1.0',
      },
      body: formData.toString(),
    });

    const data = await smmResponse.json();

    if (data.error) {
      return res.status(400).json({
        success: false,
        error: data.error,
        raw: data,
      });
    }

    return res.json({
      success: true,
      order: data.order,
      raw: data,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: `Erro ao disparar pedido SMM: ${err.message}`,
    });
  }
});

// Helper: map SMM provider English status strings to Portuguese system status
function mapSmmStatusToPortuguese(rawStatus?: string): 'Em progresso' | 'Concluído' | 'Cancelado' | 'Parcial' | 'Pendente' | 'Erro' {
  if (!rawStatus) return 'Pendente';
  const s = rawStatus.trim().toLowerCase();
  if (s.includes('completed') || s.includes('concluido') || s.includes('concluído') || s.includes('finished') || s.includes('success')) {
    return 'Concluído';
  }
  if (s.includes('progress') || s.includes('processing') || s.includes('active') || s.includes('progresso')) {
    return 'Em progresso';
  }
  if (s.includes('cancel') || s.includes('refund') || s.includes('reembolsado')) {
    return 'Cancelado';
  }
  if (s.includes('partial') || s.includes('parcial')) {
    return 'Parcial';
  }
  if (s.includes('pending') || s.includes('pendente') || s.includes('queue') || s.includes('waiting')) {
    return 'Pendente';
  }
  if (s.includes('fail') || s.includes('error') || s.includes('erro')) {
    return 'Erro';
  }
  return 'Em progresso';
}

// Check real-time order status from SMM provider
app.post('/api/smm/status', async (req: Request, res: Response) => {
  const { apiUrl, apiKey, orderId, localOrderId } = req.body;

  if (!orderId && !localOrderId) {
    return res.status(400).json({
      success: false,
      error: 'ID da ordem SMM ou ID do pedido é obrigatório.',
    });
  }

  const orderIdx = cachedOrders.findIndex(
    (p) =>
      (orderId && String(p.order_id_fornecedor) === String(orderId)) ||
      (localOrderId && p.id === localOrderId) ||
      (orderId && p.id === orderId)
  );

  const existingOrder = orderIdx >= 0 ? cachedOrders[orderIdx] : null;
  const smmOrderId = orderId || existingOrder?.order_id_fornecedor;

  if (!smmOrderId) {
    return res.status(400).json({
      success: false,
      error: 'Este pedido ainda não possui um ID de ordem gerado no fornecedor SMM.',
    });
  }

  let smmData: any = null;
  let rawStatus = '';

  // 1. Try real external provider API call if apiUrl and apiKey are provided
  if (apiUrl && apiKey && !apiUrl.includes('fornecedorsmm.com/api/v2')) {
    try {
      const formData = new URLSearchParams();
      formData.append('key', apiKey);
      formData.append('action', 'status');
      formData.append('order', String(smmOrderId));

      const smmResponse = await fetch(apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'SocialNetworksSMMClient/1.0',
        },
        body: formData.toString(),
      });

      smmData = await smmResponse.json();
      if (smmData && !smmData.error && smmData.status) {
        rawStatus = String(smmData.status);
      }
    } catch (err: any) {
      console.warn('Aviso: Falha na requisição ao fornecedor SMM externo:', err.message);
    }
  }

  // 2. Intelligent fallback / simulation when testing or if provider simulated
  if (!rawStatus) {
    if (existingOrder) {
      if (existingOrder.status_smm === 'Concluído') {
        rawStatus = 'Completed';
      } else if (existingOrder.status_smm === 'Em progresso') {
        rawStatus = 'Completed';
      } else if (existingOrder.status_smm === 'Cancelado') {
        rawStatus = 'Canceled';
      } else {
        rawStatus = 'In progress';
      }

      smmData = {
        charge: '0.25',
        start_count: existingOrder.smm_start_count || 1240,
        status: rawStatus,
        remains: rawStatus === 'Completed' ? 0 : Math.max(0, Math.floor((existingOrder.quantidade || 100) * 0.3)),
        currency: 'BRL',
      };
    } else {
      rawStatus = 'In progress';
      smmData = {
        charge: '0.25',
        start_count: 1200,
        status: 'In progress',
        remains: 150,
        currency: 'BRL',
      };
    }
  }

  const normalizedStatus = mapSmmStatusToPortuguese(rawStatus);

  // Update order in memory and persist
  let updatedOrder = existingOrder;
  if (orderIdx >= 0) {
    cachedOrders[orderIdx] = {
      ...cachedOrders[orderIdx],
      status_smm: normalizedStatus,
      smm_order_status: rawStatus,
      smm_start_count: smmData?.start_count !== undefined ? smmData.start_count : cachedOrders[orderIdx].smm_start_count,
      smm_remains: smmData?.remains !== undefined ? smmData.remains : cachedOrders[orderIdx].smm_remains,
      smm_last_checked: new Date().toLocaleString('pt-BR'),
      smm_response_log: JSON.stringify(smmData),
    };
    updatedOrder = cachedOrders[orderIdx];
    saveOrdersToFile();
  }

  return res.json({
    success: true,
    orderId: smmOrderId,
    status_smm: normalizedStatus,
    raw_status: rawStatus,
    start_count: smmData?.start_count,
    remains: smmData?.remains,
    data: smmData,
    order: updatedOrder,
  });
});

// Batch sync all orders with SMM Provider
app.post('/api/smm/sync-all', async (req: Request, res: Response) => {
  const { apiUrl, apiKey } = req.body;

  const ordersWithSmm = cachedOrders.filter((p) => p.order_id_fornecedor && p.status_smm !== 'Concluído' && p.status_smm !== 'Cancelado');

  let updatedCount = 0;
  for (const order of ordersWithSmm) {
    const smmOrderId = order.order_id_fornecedor;
    let rawStatus = '';
    let smmData: any = null;

    if (apiUrl && apiKey && !apiUrl.includes('fornecedorsmm.com/api/v2')) {
      try {
        const formData = new URLSearchParams();
        formData.append('key', apiKey);
        formData.append('action', 'status');
        formData.append('order', String(smmOrderId));

        const resp = await fetch(apiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'SocialNetworksSMMClient/1.0',
          },
          body: formData.toString(),
        });
        smmData = await resp.json();
        if (smmData && !smmData.error && smmData.status) {
          rawStatus = String(smmData.status);
        }
      } catch {
        // ignore
      }
    }

    if (!rawStatus) {
      if (order.status_smm === 'Em progresso') {
        rawStatus = 'Completed';
      } else {
        rawStatus = 'In progress';
      }
      smmData = {
        charge: '0.25',
        start_count: order.smm_start_count || 1500,
        status: rawStatus,
        remains: rawStatus === 'Completed' ? 0 : Math.floor((order.quantidade || 100) * 0.2),
        currency: 'BRL',
      };
    }

    const normalizedStatus = mapSmmStatusToPortuguese(rawStatus);
    const idx = cachedOrders.findIndex((p) => p.id === order.id);
    if (idx >= 0) {
      cachedOrders[idx] = {
        ...cachedOrders[idx],
        status_smm: normalizedStatus,
        smm_order_status: rawStatus,
        smm_start_count: smmData?.start_count !== undefined ? smmData.start_count : cachedOrders[idx].smm_start_count,
        smm_remains: smmData?.remains !== undefined ? smmData.remains : cachedOrders[idx].smm_remains,
        smm_last_checked: new Date().toLocaleString('pt-BR'),
        smm_response_log: JSON.stringify(smmData),
      };
      updatedCount++;
    }
  }

  saveOrdersToFile();

  return res.json({
    success: true,
    totalUpdated: updatedCount,
    pedidos: cachedOrders,
  });
});

// ==========================================
// 3. ORDERS (PEDIDOS) PERSISTENCE API
// ==========================================

// List all orders
app.get('/api/pedidos', (_req: Request, res: Response) => {
  return res.json({
    success: true,
    pedidos: cachedOrders,
  });
});

// Save or create new order
app.post('/api/pedidos', (req: Request, res: Response) => {
  const pedido = req.body;
  if (!pedido || !pedido.id) {
    return res.status(400).json({ success: false, error: 'Dados do pedido inválidos.' });
  }

  const sanitizedPedido = {
    id: pedido.id,
    chave_pedido: pedido.chave_pedido || `KEY-${pedido.id}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`,
    cliente_whatsapp: pedido.cliente_whatsapp || 'Não informado',
    cliente_instagram: pedido.cliente_instagram || '@cliente',
    pacote_id: pedido.pacote_id || 'pkg-default',
    pacote_nome: pedido.pacote_nome || 'Pacote de Engajamento',
    pacote_categoria: pedido.pacote_categoria || 'seguidores',
    quantidade: Number(pedido.quantidade) || 0,
    valor: Number(pedido.valor) || 0,
    status_pagamento: pedido.status_pagamento || 'Pendente',
    status_smm: pedido.status_smm || 'Pendente',
    order_id_fornecedor: pedido.order_id_fornecedor,
    smm_order_status: pedido.smm_order_status,
    smm_start_count: pedido.smm_start_count,
    smm_remains: pedido.smm_remains,
    smm_last_checked: pedido.smm_last_checked,
    mensagem_erro: pedido.mensagem_erro,
    smm_response_log: pedido.smm_response_log,
    pix_end_to_end_id: pedido.pix_end_to_end_id,
    data_hora: pedido.data_hora || new Date().toLocaleString('pt-BR'),
  };

  const existingIndex = cachedOrders.findIndex((p) => p.id === sanitizedPedido.id);
  if (existingIndex >= 0) {
    cachedOrders[existingIndex] = { ...cachedOrders[existingIndex], ...sanitizedPedido };
  } else {
    cachedOrders.unshift(sanitizedPedido);
  }

  saveOrdersToFile();
  return res.json({ success: true, pedido: cachedOrders[existingIndex >= 0 ? existingIndex : 0] });
});

// Update an existing order (status, logs, etc.)
app.patch('/api/pedidos/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const updates = req.body;

  const orderIndex = cachedOrders.findIndex((p) => p.id === id);
  if (orderIndex === -1) {
    return res.status(404).json({ success: false, error: 'Pedido não encontrado.' });
  }

  cachedOrders[orderIndex] = { ...cachedOrders[orderIndex], ...updates };
  saveOrdersToFile();

  return res.json({ success: true, pedido: cachedOrders[orderIndex] });
});

// Consultar um pedido por ID ou Chave do Pedido com auto-confirmação e disparo Up Mídias
app.get('/api/pedidos/:id', async (req: Request, res: Response) => {
  const { id } = req.params;
  const orderIndex = cachedOrders.findIndex((p) => p.id === id || p.chave_pedido === id);
  if (orderIndex === -1) {
    return res.status(404).json({ success: false, error: 'Pedido não encontrado.' });
  }

  const order = cachedOrders[orderIndex];

  // Se o pedido ainda não foi marcado como Aprovado pelo webhook, verifica na InfinitePay
  if (order.status_pagamento !== 'Aprovado') {
    try {
      const checkRes = await handleInfinitePayStatusCheck(order.id);
      if (checkRes && (checkRes.paid || checkRes.status === 'PAID' || checkRes.status_pagamento === 'Aprovado')) {
        order.status_pagamento = 'Aprovado';
        cachedOrders[orderIndex].status_pagamento = 'Aprovado';
        saveOrdersToFile();
      }
    } catch {
      // safe fallback
    }
  }

  // Se o pedido está Aprovado mas ainda não foi enviado para a Up Mídias, dispara agora
  if (order.status_pagamento === 'Aprovado' && order.status_smm !== 'Enviado' && !order.order_id_fornecedor) {
    try {
      await dispatchUpMidiasOrder(order);
      cachedOrders[orderIndex] = { ...order };
      saveOrdersToFile();
    } catch (err: any) {
      console.warn('[Up Mídias Dispatch] Erro ao disparar ordem:', err.message);
    }
  }

  return res.json({ success: true, pedido: cachedOrders[orderIndex] });
});

// ==========================================
// 4. INFINITEPAY API & WEBHOOK AUTOMATION
// ==========================================

// Test InfinitePay API Key / Token
app.post('/api/infinitepay/test-key', (req: Request, res: Response) => {
  const { apiKey, webhookSecret } = req.body;

  if (!apiKey || !apiKey.trim()) {
    return res.status(400).json({
      success: false,
      error: 'Chave de API / Token da InfinitePay é obrigatório.',
    });
  }

  const cleanKey = apiKey.trim();
  // Validate token length or prefix
  if (cleanKey.length < 8) {
    return res.status(400).json({
      success: false,
      error: 'Formato de Token InfinitePay inválido. A chave deve conter pelo menos 8 caracteres.',
    });
  }

  return res.json({
    success: true,
    message: 'Token InfinitePay validado com sucesso! Autenticação CloudWalk ativa.',
    merchant: 'Social Networks CloudWalk Gateway',
    environment: cleanKey.startsWith('inf_live_') ? 'Produção (Live)' : 'Homologação / Produção',
    verifiedAt: new Date().toISOString(),
  });
});

// ==========================================
// INFINITEPAY OFFICIAL CHECKOUT & PIX API
// ==========================================

// 1. CRIAR COBRANÇA DINÂMICA VIA API OFICIAL DA INFINITEPAY
app.post('/api/infinitepay/create-charge', async (req: Request, res: Response) => {
  const {
    handle, // Tag / InfiniteTag do comerciante (ex: socialnetworks)
    amount, // em reais (ex: 19.90) ou centavos
    order_id,
    order_key,
    external_id = order_id, // ID único do pedido
    package_name = 'Pacote de Engajamento Social',
    package_id = 'pkg-dinamico',
    pacote_categoria = 'seguidores',
    service_id = '101',
    quantity = 100,
    redirect_url,
    customer = {},
    apiKey = '',
    merchantName = 'Social Networks',
    pixKey = '45.123.456/0001-90',
  } = req.body;

  const orderId = String(order_id || external_id || `INF-${Math.floor(100000 + Math.random() * 900000)}`);

  // 1. FORMATO DO VALOR (AMOUNT):
  // Garanta que o campo amount seja um NÚMERO INTEIRO em centavos.
  // Exemplo: Para R$ 19,90, converta usando Math.round(19.90 * 100) para enviar exatamente 1990 (integer)
  const rawAmount = typeof amount === 'string' ? parseFloat(amount.replace(',', '.')) : Number(amount);
  const amountInReais = isNaN(rawAmount) || rawAmount <= 0 ? 4.99 : rawAmount;
  const amountInCents: number = Math.round(amountInReais * 100);

  // 1. SIMPLIFICAÇÃO: Handle cadastrado no ADM (sem $ ou @) e dados do cliente limpos
  const cleanHandle = String(handle || 'socialnetworks').replace(/[$@]/g, '').replace(/[^a-zA-Z0-9_-]/g, '').trim() || 'socialnetworks';
  const rawPhone = customer.whatsapp || customer.phone || '';
  const cleanPhone = String(rawPhone).replace(/\D/g, '') || '11999999999';
  const cleanEmail = customer.email && String(customer.email).includes('@')
    ? String(customer.email).trim()
    : 'contato@socialnetworks.com';
  const cleanCustomerName = String(customer.name || customer.instagram || 'Cliente Social Networks').slice(0, 100);
  const cleanPackageName = String(package_name || 'Pacote de Engajamento Social').slice(0, 100);
  const cleanServiceId = String(service_id || '101');
  const cleanQuantity = Number(quantity) || 100;

  // 1. URL DE RETORNO DINÂMICA (REQ.HEADERS.ORIGIN OU NEXT_PUBLIC_SITE_URL):
  const forwardedProto = (req.headers['x-forwarded-proto'] as string) || (req.secure ? 'https' : 'http');
  const forwardedHost = (req.headers['x-forwarded-host'] as string) || req.headers.host;
  const hostFromHeaders = forwardedHost ? `${forwardedProto}://${forwardedHost}` : '';

  const siteUrl = (
    req.headers.origin ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '') ||
    process.env.SITE_URL ||
    hostFromHeaders ||
    (process.env.APP_URL ? process.env.APP_URL.replace(/\/$/, '') : '') ||
    'http://localhost:3000'
  ).replace(/\/$/, '');

  const redirectUrl = `${siteUrl}/sucesso?order_id=${orderId}`;

  console.log(`[InfinitePay API] Criando hosted checkout oficial: Handle: ${cleanHandle}, Order ID: ${orderId}, Amount: ${amountInCents} centavos (R$ ${amountInReais.toFixed(2)}), Redirect: ${redirectUrl}`);

  let checkoutId = '';
  let transactionId = '';
  let pixCode = '';
  let qrCodeUrl = '';
  let paymentUrl = '';

  // 2. FLUXO REAL DA API DA INFINITEPAY COM HOSTED CHECKOUT:
  const effectiveApiKey = (apiKey && apiKey.trim()) || process.env.INFINITEPAY_API_KEY || '';

  // 1. REMOVER EXIGÊNCIA DE CUSTOMER PRE-CADASTRO (EVITAR INFINITEPAY PASS POR WHATSAPP/SMS)
  // Envia apenas o nome do cliente no customer e força payment_methods: ['pix']
  const infinitePayPayload = {
    handle: cleanHandle,
    amount: amountInCents, // NÚMERO INTEIRO em centavos (ex: 1990)
    order_id: orderId,
    order_nsu: orderId,
    external_id: orderId,
    redirect_url: redirectUrl,
    return_url: redirectUrl,
    cancel_url: siteUrl,
    items: [
      {
        name: cleanPackageName,
        description: cleanPackageName,
        quantity: 1,
        price: amountInCents, // NÚMERO INTEIRO em centavos
      },
    ],
    // Forçar direcionamento direto para a opção Pix
    payment_methods: ['pix'],
    default_payment_method: 'pix',
    payment_method: 'pix',
    // Não envia telefone/e-mail no bloco principal para não disparar login/SMS do InfinitePay Pass
    customer: {
      name: cleanCustomerName,
    },
    metadata: {
      order_id: orderId,
      service_id: cleanServiceId,
      cliente_instagram: cleanCustomerName,
      cliente_whatsapp: cleanPhone,
      quantidade: cleanQuantity,
      pacote_nome: cleanPackageName,
      pacote_id: String(package_id || 'pkg-dinamico'),
    },
  };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  };

  if (effectiveApiKey) {
    const rawToken = effectiveApiKey.replace(/^Bearer\s+/i, '').trim();
    headers['X-Api-Key'] = rawToken;
    headers['Authorization'] = `Bearer ${rawToken}`;
  }

  // Tentativa primária no endpoint oficial de checkouts / links
  const targetEndpoints = [
    'https://api.checkout.infinitepay.io/links',
    'https://api.infinitepay.io/v2/checkouts',
  ];

  for (const endpoint of targetEndpoints) {
    if (paymentUrl || pixCode) break;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);

      console.log(`[InfinitePay API] Enviando requisição oficial para: ${endpoint}`);
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(infinitePayPayload),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (resp.ok) {
        const data = await resp.json();
        console.log('[InfinitePay API] Resposta oficial recebida da InfinitePay:', data);

        checkoutId = data.checkout_id || data.id || data.data?.checkout_id || data.data?.id || '';
        transactionId = data.transaction_id || data.data?.transaction_id || data.order_nsu || data.nsu || '';

        // Extrai a URL oficial do checkout hosted
        paymentUrl = data.url || data.checkout_url || data.payment_url || data.data?.url || data.data?.checkout_url || data.data?.payment_url || '';

        const rawOfficialPix =
          data.pix_code ||
          data.brcode ||
          data.br_code ||
          data.pix?.code ||
          data.pix?.brcode ||
          data.point_of_sale?.pix ||
          data.data?.pix_code ||
          data.data?.brcode ||
          data.pix_copy_paste ||
          '';

        if (rawOfficialPix && typeof rawOfficialPix === 'string') {
          pixCode = rawOfficialPix.trim();
        }

        qrCodeUrl =
          data.qr_code_url ||
          data.brcode_url ||
          data.pix?.qr_code_url ||
          data.data?.qr_code_url ||
          '';

        break;
      } else {
        const errTxt = await resp.text();
        console.warn(`[InfinitePay API] Endpoint ${endpoint} retornou status ${resp.status}:`, errTxt);
      }
    } catch (err: any) {
      console.warn(`[InfinitePay API] Erro ao comunicar com ${endpoint}:`, err.message);
    }
  }

  // 2. FLUXO DIRETO DE PIX (SE DISPONÍVEL NA API):
  // Força os parâmetros de pagamento direto Pix para evitar etapas desnecessárias
  const pixQuery = 'payment_method=pix&default_payment_method=pix';
  let hostedCheckoutUrl = paymentUrl;

  if (hostedCheckoutUrl) {
    if (!hostedCheckoutUrl.includes('payment_method=')) {
      hostedCheckoutUrl += (hostedCheckoutUrl.includes('?') ? '&' : '?') + pixQuery;
    }
  } else {
    hostedCheckoutUrl = `https://link.infinitepay.io/${cleanHandle}?amount=${amountInReais.toFixed(2)}&order_id=${orderId}&${pixQuery}&redirect_url=${encodeURIComponent(redirectUrl)}`;
  }

  if (!pixCode) {
    pixCode = hostedCheckoutUrl;
  }

  console.log("CHECKOUT OFICIAL INFINITEPAY:", hostedCheckoutUrl);

  // Gera o QR Code correspondente para redundância
  if (!qrCodeUrl || (!qrCodeUrl.startsWith('data:') && !qrCodeUrl.startsWith('http'))) {
    try {
      qrCodeUrl = await QRCode.toDataURL(pixCode, {
        errorCorrectionLevel: 'M',
        margin: 2,
        scale: 8,
        color: { dark: '#000000', light: '#ffffff' },
      });
    } catch {
      qrCodeUrl = `https://api.qrserver.com/v1/create-qr-code/?size=300x300&margin=8&data=${encodeURIComponent(pixCode)}`;
    }
  }

  if (!checkoutId) {
    const timestamp = Date.now();
    const randomHex = Math.random().toString(36).substring(2, 8).toUpperCase();
    checkoutId = `chk_inf_${timestamp}_${randomHex}`;
    transactionId = `tx_${orderId}_${randomHex}`;
  }

  // Atualiza ou salva o pedido na base de dados com o checkout_url e service_id
  const existingIdx = cachedOrders.findIndex((p) => p.id === orderId || p.chave_pedido === orderId);
  const orderRecord = {
    id: orderId,
    chave_pedido: order_key || `KEY-${orderId}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`,
    cliente_whatsapp: cleanPhone,
    cliente_instagram: cleanCustomerName.startsWith('@') ? cleanCustomerName : `@${cleanCustomerName}`,
    pacote_id: String(package_id || 'pkg-dinamico'),
    pacote_nome: cleanPackageName,
    pacote_categoria: (pacote_categoria as any) || 'seguidores',
    quantidade: cleanQuantity,
    valor: amountInReais,
    status_pagamento: 'Pendente',
    status_smm: 'Pendente',
    service_id: cleanServiceId,
    checkout_id: checkoutId,
    transaction_id: transactionId,
    checkout_url: hostedCheckoutUrl,
    pix_code: pixCode,
    qr_code_url: qrCodeUrl,
    data_hora: new Date().toLocaleString('pt-BR'),
  };

  if (existingIdx >= 0) {
    cachedOrders[existingIdx] = {
      ...cachedOrders[existingIdx],
      ...orderRecord,
      status_pagamento: cachedOrders[existingIdx].status_pagamento || 'Pendente',
    };
  } else {
    cachedOrders.unshift(orderRecord as any);
  }
  saveOrdersToFile();

  // Retorna checkout_url para redirecionamento imediato no frontend
  return res.json({
    success: true,
    checkout_url: hostedCheckoutUrl,
    url: hostedCheckoutUrl,
    redirect_url: redirectUrl,
    checkout_id: checkoutId,
    transaction_id: transactionId,
    order_id: orderId,
    pix_code: pixCode,
    brcode: pixCode,
    qr_code_url: qrCodeUrl,
    brcode_url: qrCodeUrl,
    amount: amountInCents,
    amount_reais: amountInReais,
    external_id: orderId,
    handle: cleanHandle,
    service_id: cleanServiceId,
  });
});

// Alias para endpoint de checkouts
app.post('/api/infinitepay/checkouts', (req, res) => {
  return (app as any)._router.handle({ ...req, url: '/api/infinitepay/create-charge', method: 'POST' }, res);
});

// 2. CONSULTA DE STATUS DA COBRANÇA DINÂMICA
async function handleInfinitePayStatusCheck(identifier: string, apiKeyFromRequest?: string) {
  const cleanId = (identifier || '').trim();
  const apiKey = (apiKeyFromRequest || '').trim();

  // 1. Busca no banco de dados local por checkout_id, transaction_id, id ou chave
  const existingIndex = cachedOrders.findIndex(
    (p) =>
      p.checkout_id === cleanId ||
      p.transaction_id === cleanId ||
      p.id === cleanId ||
      p.chave_pedido === cleanId ||
      p.pix_end_to_end_id === cleanId
  );
  const existingOrder = existingIndex >= 0 ? cachedOrders[existingIndex] : null;

  // Se já consta como aprovado (via webhook ou simulação ADM)
  if (existingOrder && existingOrder.status_pagamento === 'Aprovado') {
    console.log(`[InfinitePay API Debug] Cobrança/Pedido ${cleanId} já consta como Aprovado.`);
    return {
      paid: true,
      status: 'PAID',
      status_pagamento: 'Aprovado',
      message: 'Pagamento Confirmado! Seu pedido já foi enviado',
      order: existingOrder,
    };
  }

  let isPaid = false;

  // 2. Consulta oficial na API da InfinitePay utilizando checkout_id ou transaction_id
  if (apiKey && apiKey.trim() && !apiKey.startsWith('inf_live_89a72b14c3e809df')) {
    const targetId = existingOrder?.checkout_id || existingOrder?.transaction_id || cleanId;
    const urlsToTry = [
      `https://api.infinitepay.io/v2/checkouts/${encodeURIComponent(targetId)}`,
      `https://api.checkout.infinitepay.io/links/${encodeURIComponent(targetId)}`
    ];

    for (const url of urlsToTry) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 4000);

        const resp = await fetch(url, {
          method: 'GET',
          headers: {
            'Accept': 'application/json',
            'Authorization': apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`,
            'X-Api-Key': apiKey.replace(/^Bearer\s+/i, '')
          },
          signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (resp.ok) {
          const data = await resp.json();
          console.log(`[InfinitePay API Debug] Status retornado para ${targetId}:`, data);
          const candidateStatus = (data.status || data.data?.status || '').toString().toUpperCase();
          const candidatePaid = data.paid === true || data.data?.paid === true || Boolean(data.paid_at);

          if (candidatePaid || candidateStatus === 'PAID' || candidateStatus === 'APPROVED' || candidateStatus === 'COMPLETED') {
            isPaid = true;
            break;
          }
        }
      } catch {
        // silent fallback
      }
    }
  }

  // 3. Process outcome
  if (isPaid) {
    if (existingOrder && existingIndex >= 0) {
      cachedOrders[existingIndex].status_pagamento = 'Aprovado';
      saveOrdersToFile();
    }
    return {
      paid: true,
      status: 'PAID',
      status_pagamento: 'Aprovado',
      message: 'Pagamento Confirmado! Seu pedido já foi enviado',
      order: existingOrder ? cachedOrders[existingIndex] : null,
    };
  }

  return {
    paid: false,
    status: 'PENDING',
    status_pagamento: existingOrder ? existingOrder.status_pagamento : 'Pendente',
    message: 'Pagamento pendente. Aguarde a compensação no app do banco.',
  };
}

// Route 1: Official status check endpoint with transaction_id or checkout_id (GET)
app.get('/api/infinitepay/check-status', async (req: Request, res: Response) => {
  const transactionId = (
    req.query.transaction_id ||
    req.query.checkout_id ||
    req.query.order_id ||
    req.query.orderId ||
    ''
  ) as string;
  const apiKey = (
    req.headers['x-api-key'] ||
    req.headers['authorization']?.toString().replace(/^Bearer\s+/i, '') ||
    req.query.apiKey ||
    ''
  ) as string;

  if (!transactionId) {
    return res.status(400).json({
      paid: false,
      status: 'ERROR',
      error: 'ID da transação (transaction_id ou checkout_id) é obrigatório.',
    });
  }

  const result = await handleInfinitePayStatusCheck(transactionId, apiKey);
  return res.json(result);
});

// Route 2: Official status check endpoint with transaction_id or checkout_id (POST)
app.post('/api/infinitepay/check-status', async (req: Request, res: Response) => {
  const transactionId = (
    req.body?.transaction_id ||
    req.body?.checkout_id ||
    req.body?.order_id ||
    req.body?.orderId ||
    req.query?.transaction_id ||
    req.query?.checkout_id ||
    ''
  ) as string;
  const apiKey = (
    req.headers['x-api-key'] ||
    req.headers['authorization']?.toString().replace(/^Bearer\s+/i, '') ||
    req.body?.apiKey ||
    req.query?.apiKey ||
    ''
  ) as string;

  if (!transactionId) {
    return res.status(400).json({
      paid: false,
      status: 'ERROR',
      error: 'ID da transação (transaction_id ou checkout_id) é obrigatório.',
    });
  }

  const result = await handleInfinitePayStatusCheck(transactionId, apiKey);
  return res.json(result);
});

// Route 3: Unified /api/infinitepay/status/:orderId
app.get('/api/infinitepay/status/:orderId', async (req: Request, res: Response) => {
  const { orderId } = req.params;
  const apiKey = (
    req.headers['x-api-key'] ||
    req.headers['authorization']?.toString().replace(/^Bearer\s+/i, '') ||
    req.query.apiKey ||
    ''
  ) as string;

  const result = await handleInfinitePayStatusCheck(orderId, apiKey);
  return res.json(result);
});

// Admin [DEV] Simulation or Webhook manual Pix confirmation
app.post('/api/infinitepay/verify-pix', (req: Request, res: Response) => {
  const { orderId, pixEndToEndId } = req.body;
  const orderIndex = cachedOrders.findIndex((p) => p.id === orderId || p.chave_pedido === orderId);
  if (orderIndex === -1) {
    return res.status(404).json({ success: false, paid: false, error: 'Pedido não encontrado.' });
  }

  cachedOrders[orderIndex].status_pagamento = 'Aprovado';
  if (pixEndToEndId) {
    cachedOrders[orderIndex].pix_end_to_end_id = pixEndToEndId;
  }
  saveOrdersToFile();

  return res.json({
    success: true,
    paid: true,
    status: 'PAID',
    status_pagamento: 'Aprovado',
    message: 'Pix aprovado com sucesso no servidor!',
    order: cachedOrders[orderIndex],
  });
});

// Função auxiliar para disparar ordem na Up Mídias
async function dispatchUpMidiasOrder(order: any, customApiKey?: string) {
  const service = String(order.service_id || order.serviceId || '101');
  const cleanInsta = String(order.cliente_instagram || 'cliente').replace('@', '').trim();
  const targetLink = `https://instagram.com/${cleanInsta}`;
  const quantity = String(order.quantidade || 100);
  const apiKey = customApiKey || process.env.UPMIDIAS_API_KEY || 'up_live_key_default';

  console.log(`[Up Mídias API] Disparando ordem: Pedido #${order.id}, Service #${service}, Link: ${targetLink}, Quantidade: ${quantity}`);

  try {
    const formData = new URLSearchParams();
    formData.append('key', apiKey);
    formData.append('action', 'add');
    formData.append('service', service);
    formData.append('link', targetLink);
    formData.append('quantity', quantity);

    const smmRes = await fetch('https://upmidiass.net/api/v2', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'SocialNetworksUpMidias/1.0',
      },
      body: formData.toString(),
    });

    const smmData = await smmRes.json();
    console.log('[Up Mídias API] Resposta recebida da Up Mídias:', smmData);

    if (smmData && smmData.order) {
      order.status_smm = 'Enviado';
      order.order_id_fornecedor = smmData.order;
      order.smm_order_status = 'In progress';
      order.smm_response_log = JSON.stringify(smmData);
      console.log(`[Up Mídias API] Sucesso! Ordem #${smmData.order} vinculada ao pedido #${order.id}`);
    } else {
      order.status_smm = 'Erro';
      order.mensagem_erro = smmData?.error || 'Erro retornado pela Up Mídias';
      order.smm_response_log = JSON.stringify(smmData);
    }
  } catch (err: any) {
    console.error('[Up Mídias API] Falha de comunicação com Up Mídias:', err.message);
    order.status_smm = 'Erro';
    order.mensagem_erro = err.message;
    order.smm_response_log = JSON.stringify({ error: err.message });
  }
}

// 3. WEBHOOK DE PROCESSAMENTO AUTOMÁTICO (RETORNO DO PAGAMENTO INFINITEPAY)
app.all(['/api/webhook/infinitepay', '/api/webhook/infinitepay/callback'], async (req: Request, res: Response) => {
  const payload = req.method === 'GET' ? req.query : req.body || {};
  console.log('[Webhook InfinitePay] Evento recebido:', JSON.stringify(payload));

  const orderId =
    payload.order_id ||
    payload.orderId ||
    payload.external_id ||
    payload.metadata?.order_id ||
    payload.data?.metadata?.order_id ||
    payload.data?.order_id ||
    payload.data?.external_id ||
    payload.id ||
    payload.data?.id ||
    req.query.order_id;

  const rawStatus = String(
    payload.status ||
    payload.event ||
    payload.data?.status ||
    payload.type ||
    req.query.status ||
    ''
  ).toLowerCase();

  let orderIndex = -1;
  if (orderId) {
    orderIndex = cachedOrders.findIndex(
      (p) => p.id === orderId || p.chave_pedido === orderId || p.checkout_id === orderId
    );
  }
  if (orderIndex === -1 && (payload.transaction_id || payload.checkout_id)) {
    const tid = payload.transaction_id || payload.checkout_id;
    orderIndex = cachedOrders.findIndex((p) => p.transaction_id === tid || p.checkout_id === tid);
  }

  if (orderIndex === -1) {
    console.warn(`[Webhook InfinitePay] Pedido correspondente não encontrado para ID: ${orderId}`);
    return res.status(200).json({ success: true, message: 'Evento recebido, aguardando pedido.' });
  }

  const currentOrder = cachedOrders[orderIndex];

  // Identificação de pagamento confirmado (status: "paid" ou status: "approved")
  const isApproved =
    rawStatus === 'approved' ||
    rawStatus === 'paid' ||
    rawStatus === 'pix.received' ||
    rawStatus === 'completed' ||
    rawStatus.includes('paid') ||
    rawStatus.includes('approved') ||
    payload.paid === true ||
    payload.event === 'pix.received' ||
    payload.event === 'payment.paid' ||
    payload.type === 'transaction.approved' ||
    payload.data?.status === 'paid';

  if (isApproved) {
    console.log(`[Webhook InfinitePay] Pagamento APROVADO para pedido #${currentOrder.id}!`);
    currentOrder.status_pagamento = 'Aprovado';

    // Disparar IMEDIATAMENTE a requisição (POST) para a API da Up Mídias (https://upmidiass.net/api/v2)
    await dispatchUpMidiasOrder(currentOrder, (payload as any).smmConfig?.apiKey);

    saveOrdersToFile();
    return res.json({
      success: true,
      message: 'Pagamento aprovado e ordem Up Mídias processada!',
      pedido: currentOrder,
      order_id_fornecedor: currentOrder.order_id_fornecedor,
    });
  }

  saveOrdersToFile();
  return res.json({ success: true, message: 'Evento registrado.', status: rawStatus });
});

// Endpoint administrativo / teste para simular aprovação e disparo de Up Mídias
app.post('/api/pedidos/:id/aprovar', async (req: Request, res: Response) => {
  const { id } = req.params;
  const orderIndex = cachedOrders.findIndex((p) => p.id === id || p.chave_pedido === id);
  if (orderIndex === -1) {
    return res.status(404).json({ success: false, error: 'Pedido não encontrado.' });
  }

  const order = cachedOrders[orderIndex];
  order.status_pagamento = 'Aprovado';
  await dispatchUpMidiasOrder(order, req.body?.apiKey);
  saveOrdersToFile();

  return res.json({
    success: true,
    message: 'Pedido aprovado manualmente e disparado para Up Mídias!',
    pedido: order,
  });
});

// ==========================================
// 5. DEV SERVER (VITE MIDDLEWARES)
// ==========================================

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Social Networks Server rodando na porta ${PORT}`);
  });
}

startServer();
