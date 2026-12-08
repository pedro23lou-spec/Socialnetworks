import React, { useState, useEffect } from 'react';
import {
  PackageItem,
  InfinitePayConfig,
  Pedido,
  SmmConfig,
  SupabaseConfig,
  WhatsAppConfig,
} from '../types';
import { useToast } from './Toast';
import {
  getSavedSmmConfig,
  saveSmmConfig,
  testSmmConnection,
  sendOrderToSmm,
  checkSmmOrderStatus,
  syncAllSmmOrders
} from '../services/smmService';
import {
  fetchPedidos,
  updatePedido,
  getSavedSupabaseConfig,
  saveSupabaseConfig,
  SUPABASE_SQL_SCHEMA
} from '../services/supabaseService';
import {
  BackendStorageDriver,
  fetchAdminSettingsFromServer,
  saveAdminSettingsToServer,
} from '../services/settingsService';
import { getAdminAuthHeaders } from '../services/adminAuthService';
import { safeParseJsonResponse } from '../utils/safeFetchJson';
import { formatInstagramTarget } from '../utils/infinitePayValidator';

import { AdminSidebar, AdminTab } from './admin/AdminSidebar';
import { AdminMobileNav } from './admin/AdminMobileNav';
import { DashboardSection } from './admin/DashboardSection';
import { PackagesSection } from './admin/PackagesSection';
import { OrdersSection } from './admin/OrdersSection';
import { SettingsSection, SettingsSubTab } from './admin/SettingsSection';
import { OrderDetailsModal } from './admin/OrderDetailsModal';
import { LogoutConfirmModal } from './admin/LogoutConfirmModal';

interface AdminPanelProps {
  packages: PackageItem[];
  onSavePackage: (pkg: PackageItem) => void;
  onDeletePackage: (id: string) => void;
  onToggleActive: (id: string) => void;
  onResetDefaults: () => void;
  onGoToStore: () => void;
  onLogout?: () => void;
  onRequireReauth?: () => void;
  infinitePayConfig: InfinitePayConfig;
  onUpdateInfinitePayConfig: (config: InfinitePayConfig) => void;
  whatsappConfig: WhatsAppConfig;
  onUpdateWhatsappConfig: (config: WhatsAppConfig) => void;
}

export const AdminPanel: React.FC<AdminPanelProps> = ({
  packages,
  onSavePackage,
  onDeletePackage,
  onToggleActive,
  onResetDefaults,
  onGoToStore,
  onLogout,
  onRequireReauth,
  infinitePayConfig,
  onUpdateInfinitePayConfig,
  whatsappConfig,
  onUpdateWhatsappConfig,
}) => {
  const { showToast } = useToast();

  // Active Tab: 'dashboard' | 'packages' | 'orders' | 'settings'
  const [activeTab, setActiveTab] = useState<AdminTab>('dashboard');

  // SubTab for Settings when navigating from quick actions
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>('smm');

  // Open creation form flag when navigated from Dashboard "Criar Pacote"
  const [openPackageFormOnLoad, setOpenPackageFormOnLoad] = useState(false);

  // Logout modal state
  const [isLogoutModalOpen, setIsLogoutModalOpen] = useState(false);

  // Selected order for detailed modal
  const [selectedOrderForModal, setSelectedOrderForModal] = useState<Pedido | null>(null);

  // ==========================================
  // ORDERS (PEDIDOS) STATE
  // ==========================================
  const [pedidos, setPedidos] = useState<Pedido[]>([]);
  const [isLoadingPedidos, setIsLoadingPedidos] = useState(false);
  const [isResendingSmmId, setIsResendingSmmId] = useState<string | null>(null);
  const [isCheckingSmmId, setIsCheckingSmmId] = useState<string | null>(null);
  const [isSyncingAllSmm, setIsSyncingAllSmm] = useState(false);
  const [isSimulatingPaidId, setIsSimulatingPaidId] = useState<string | null>(null);

  const reloadPedidos = async () => {
    setIsLoadingPedidos(true);
    try {
      const data = await fetchPedidos();
      setPedidos(data);
    } catch {
      // ignore
    } finally {
      setIsLoadingPedidos(false);
    }
  };

  useEffect(() => {
    reloadPedidos();
  }, [activeTab]);

  // ==========================================
  // SMM, GATEWAY & WHATSAPP CONFIG (PERSISTED IN DB)
  // ==========================================
  const [smmConfig, setSmmConfig] = useState<SmmConfig>(getSavedSmmConfig);
  const [isCheckingBalance, setIsCheckingBalance] = useState(false);
  const [storageDriver, setStorageDriver] = useState<BackendStorageDriver | undefined>(undefined);

  const storageDriverLabel = (driver?: BackendStorageDriver): string => {
    if (driver === 'postgres') return 'PostgreSQL';
    if (driver === 'supabase') return 'Supabase';
    if (driver === 'local') return 'servidor local';
    return 'servidor';
  };

  // Hydrate full admin settings from database on mount
  useEffect(() => {
    let active = true;
    fetchAdminSettingsFromServer().then((res) => {
      if (!active) return;
      if (res.requiresReauth) {
        onRequireReauth?.();
        return;
      }
      if (res.success && res.settings) {
        if (res.storageDriver) setStorageDriver(res.storageDriver);
        if (res.settings.smm) {
          setSmmConfig((prev) => {
            const merged: SmmConfig = {
              ...prev,
              ...res.settings!.smm,
              apiUrl: res.settings!.smm.apiUrl || prev.apiUrl || 'https://upmidiass.net/api/v2',
            };
            saveSmmConfig(merged);
            return merged;
          });
        }
        if (res.settings.infinitepay) {
          onUpdateInfinitePayConfig({
            ...infinitePayConfig,
            ...res.settings.infinitepay,
          });
        }
        if (res.settings.whatsapp) {
          onUpdateWhatsappConfig(res.settings.whatsapp);
        }
      }
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleRefreshSmmBalance = async () => {
    setIsCheckingBalance(true);
    try {
      const res = await testSmmConnection(
        smmConfig.apiUrl?.trim() || undefined,
        smmConfig.apiKey?.trim() || undefined
      );
      if (res.requiresReauth) {
        onRequireReauth?.();
        return;
      }
      if (res.success && res.balance !== undefined) {
        const updated: SmmConfig = {
          ...smmConfig,
          balance: res.balance,
          currency: res.currency || 'BRL',
          lastTestedAt: Date.now(),
        };
        setSmmConfig(updated);
        saveSmmConfig(updated);
        showToast(`Saldo Up Mídias atualizado: ${res.currency || 'BRL'} ${res.balance}`, 'success');
      } else {
        showToast(`Não foi possível atualizar o saldo: ${res.error || 'Erro de conexão'}`, 'error');
      }
    } catch (err: any) {
      showToast(`Erro ao consultar saldo: ${err?.message || 'falha inesperada'}`, 'error');
    } finally {
      setIsCheckingBalance(false);
    }
  };

  const handleSaveSmmConfig = async (newConfig: SmmConfig) => {
    setSmmConfig(newConfig);
    saveSmmConfig(newConfig);
    const res = await saveAdminSettingsToServer({ smm: newConfig });
    if (res.requiresReauth) {
      onRequireReauth?.();
      return;
    }
    if (res.success) {
      if (res.storageDriver) setStorageDriver(res.storageDriver);
      if (res.settings?.smm) {
        const merged = { ...newConfig, ...res.settings.smm };
        setSmmConfig(merged);
        saveSmmConfig(merged);
      }
      showToast(
        `Configurações da Up Mídias salvas no ${storageDriverLabel(res.storageDriver)}!`,
        'success'
      );
    } else {
      showToast(
        `Salvo localmente, mas falhou ao gravar no banco: ${res.error || 'erro desconhecido'}`,
        'error'
      );
    }
  };

  const handleSaveInfinitePayConfig = async (newConfig: InfinitePayConfig) => {
    onUpdateInfinitePayConfig(newConfig);
    const res = await saveAdminSettingsToServer({ infinitepay: newConfig });
    if (res.requiresReauth) {
      onRequireReauth?.();
      return;
    }
    if (res.success) {
      if (res.storageDriver) setStorageDriver(res.storageDriver);
      if (res.settings?.infinitepay) {
        onUpdateInfinitePayConfig({ ...newConfig, ...res.settings.infinitepay });
      }
      showToast(
        `Configurações InfinitePay salvas no ${storageDriverLabel(res.storageDriver)}!`,
        'success'
      );
    } else {
      showToast(
        `Salvo localmente, mas falhou ao gravar no banco: ${res.error || 'erro desconhecido'}`,
        'error'
      );
    }
  };

  const handleSaveWhatsappConfig = async (newConfig: WhatsAppConfig) => {
    onUpdateWhatsappConfig(newConfig);
    const res = await saveAdminSettingsToServer({ whatsapp: newConfig });
    if (res.requiresReauth) {
      onRequireReauth?.();
      return;
    }
    if (res.success) {
      if (res.storageDriver) setStorageDriver(res.storageDriver);
      if (res.settings?.whatsapp) {
        onUpdateWhatsappConfig(res.settings.whatsapp);
      }
      showToast(
        `WhatsApp de suporte salvo no ${storageDriverLabel(res.storageDriver)}!`,
        'success'
      );
    } else {
      showToast(
        `Salvo localmente, mas falhou ao gravar no banco: ${res.error || 'erro desconhecido'}`,
        'error'
      );
    }
  };

  // ==========================================
  // SUPABASE CONFIGURATION STATE
  // ==========================================
  const [supabaseConfig, setSupabaseConfig] = useState<SupabaseConfig>(getSavedSupabaseConfig);

  const handleSaveSupabaseConfig = (newConfig: SupabaseConfig) => {
    setSupabaseConfig(newConfig);
    saveSupabaseConfig(newConfig);
  };

  // ==========================================
  // ORDER ACTIONS: RE-SEND, STATUS, SIMULATE
  // ==========================================
  // 1. Re-send order to SMM provider (never alters status_pagamento)
  const handleResendSmm = async (pedido: Pedido) => {
    const targetPkg = packages.find((p) => p.id === pedido.pacote_id);
    const pkgServiceId =
      pedido.service_id ||
      targetPkg?.serviceId ||
      (pedido.pacote_categoria === 'seguidores' ? '101' : '102');

    const formattedTarget = formatInstagramTarget(pedido.cliente_instagram);
    if (!formattedTarget.link) {
      showToast(`Pedido #${pedido.id} sem @usuario ou link válido para envio.`, 'error');
      return;
    }

    setIsResendingSmmId(pedido.id);
    showToast(`Enviando pedido #${pedido.id} para Up Mídias (Serviço #${pkgServiceId})...`, 'info');

    try {
      const res = await sendOrderToSmm({
        apiUrl: smmConfig.apiUrl?.trim() || undefined,
        apiKey: smmConfig.apiKey?.trim() || undefined,
        service: pkgServiceId,
        link: formattedTarget.link,
        quantity: pedido.quantidade,
        localOrderId: pedido.id,
        orderSnapshot: { ...pedido, service_id: pkgServiceId },
      });

      if (res.requiresReauth) {
        onRequireReauth?.();
        return;
      }

      if (res.success && res.orderId) {
        if (res.duplicatePrevented) {
          showToast(
            res.message ||
              `Pedido #${pedido.id} já possui ordem #${res.orderId} na Up Mídias. Envio duplicado bloqueado.`,
            'info'
          );
        } else {
          showToast(
            `Pedido #${pedido.id} enviado para Up Mídias! Ordem #${res.orderId}`,
            'success'
          );
        }

        const nextOrder: Pedido = res.pedido
          ? res.pedido
          : {
              ...pedido,
              service_id: pkgServiceId,
              status_smm: 'Enviado',
              smm_status: 'sent',
              order_id_fornecedor: res.orderId,
              smm_order_id: String(res.orderId),
              smm_order_status: 'In progress',
              mensagem_erro: undefined,
              smm_error: undefined,
              smm_response_log: JSON.stringify(res.raw),
            };

        if (!res.pedido) {
          await updatePedido(
            pedido.id,
            {
              service_id: pkgServiceId,
              status_smm: 'Enviado',
              order_id_fornecedor: res.orderId,
              smm_order_status: 'In progress',
              mensagem_erro: '',
              smm_response_log: JSON.stringify(res.raw),
            },
            pedido
          );
        }

        if (selectedOrderForModal && selectedOrderForModal.id === pedido.id) {
          setSelectedOrderForModal(nextOrder);
        }
        await reloadPedidos();
      } else {
        const errorDetail = res.error || 'Erro retornado pela Up Mídias';
        const nextOrder: Pedido = res.pedido
          ? res.pedido
          : {
              ...pedido,
              service_id: pkgServiceId,
              status_smm: 'Erro',
              smm_status: 'failed',
              mensagem_erro: errorDetail,
              smm_error: errorDetail,
              smm_response_log: res.raw ? JSON.stringify(res.raw) : pedido.smm_response_log,
            };

        if (!res.pedido) {
          await updatePedido(
            pedido.id,
            {
              service_id: pkgServiceId,
              status_smm: 'Erro',
              mensagem_erro: errorDetail,
              smm_response_log: res.raw ? JSON.stringify(res.raw) : undefined,
            },
            pedido
          );
        }

        const financialNote =
          pedido.status_pagamento === 'Aprovado' ? ' (Pix mantido como Aprovado)' : '';
        showToast(`Falha na Up Mídias: ${errorDetail}${financialNote}`, 'error');
        if (selectedOrderForModal && selectedOrderForModal.id === pedido.id) {
          setSelectedOrderForModal(nextOrder);
        }
        await reloadPedidos();
      }
    } catch (err: any) {
      const errorDetail = err?.message || 'Erro inesperado ao comunicar com Up Mídias';
      showToast(`Erro ao reenviar: ${errorDetail}`, 'error');
      await reloadPedidos();
    } finally {
      setIsResendingSmmId(null);
    }
  };

  // 2. Check SMM order status in real time
  const handleCheckSmmStatus = async (pedido: Pedido) => {
    const providerOrderId = pedido.order_id_fornecedor || pedido.smm_order_id;
    if (!providerOrderId) {
      showToast('Este pedido ainda não possui um ID de ordem gerado na Up Mídias.', 'error');
      return;
    }

    setIsCheckingSmmId(pedido.id);
    try {
      const res = await checkSmmOrderStatus({
        apiUrl: smmConfig.apiUrl?.trim() || undefined,
        apiKey: smmConfig.apiKey?.trim() || undefined,
        orderId: providerOrderId,
        localOrderId: pedido.id,
      });

      if (res.requiresReauth) {
        onRequireReauth?.();
        return;
      }

      if (res.success) {
        showToast(
          `Status Up Mídias atualizado: ${res.status_smm} (Ordem #${providerOrderId})`,
          'success'
        );
        if (selectedOrderForModal && selectedOrderForModal.id === pedido.id && res.order) {
          setSelectedOrderForModal(res.order);
        }
        await reloadPedidos();
      } else {
        showToast(`Erro na consulta SMM: ${res.error}`, 'error');
      }
    } catch (err: any) {
      showToast(`Falha ao verificar status: ${err?.message || 'erro inesperado'}`, 'error');
    } finally {
      setIsCheckingSmmId(null);
    }
  };

  // 3. Batch sync all orders with SMM
  const handleSyncAllSmm = async () => {
    setIsSyncingAllSmm(true);
    showToast('Sincronizando ordens com Up Mídias...', 'info');

    try {
      const res = await syncAllSmmOrders({
        apiUrl: smmConfig.apiUrl?.trim() || undefined,
        apiKey: smmConfig.apiKey?.trim() || undefined,
      });

      if (res.requiresReauth) {
        onRequireReauth?.();
        return;
      }

      if (res.success) {
        showToast(`${res.totalUpdated || 0} pedidos sincronizados com o fornecedor SMM!`, 'success');
        await reloadPedidos();
      } else {
        showToast(`Erro ao sincronizar: ${res.error}`, 'error');
      }
    } catch (err: any) {
      showToast(`Falha na sincronização SMM: ${err?.message || 'erro inesperado'}`, 'error');
    } finally {
      setIsSyncingAllSmm(false);
    }
  };

  // 4. Approve Pix payment in DB first, then dispatch to Up Mídias independently
  const handleSimulatePixPaid = async (pedido: Pedido) => {
    setIsSimulatingPaidId(pedido.id);
    showToast(`Aprovando pagamento Pix para #${pedido.id}...`, 'info');

    const targetPkg = packages.find((p) => p.id === pedido.pacote_id);
    const pkgServiceId =
      pedido.service_id ||
      targetPkg?.serviceId ||
      (pedido.pacote_categoria === 'seguidores' ? '101' : '102');
    const pixEndToEndId =
      pedido.pix_end_to_end_id ||
      `E3265812020261108${Math.floor(10000000 + Math.random() * 90000000)}`;

    try {
      const res = await fetch('/api/orders/approve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...getAdminAuthHeaders(),
        },
        body: JSON.stringify({
          orderId: pedido.id,
          pixEndToEndId,
          serviceId: pkgServiceId,
          dispatchSmm: smmConfig.enabled !== false,
          smmConfig: {
            apiUrl: smmConfig.apiUrl?.trim() || undefined,
            apiKey: smmConfig.apiKey?.trim() || undefined,
            enabled: smmConfig.enabled !== false,
          },
          order: {
            ...pedido,
            service_id: pkgServiceId,
          },
        }),
      });

      const parsed = await safeParseJsonResponse(res);
      if (parsed.status === 401) {
        onRequireReauth?.();
        return;
      }

      if (!parsed.ok || !parsed.data?.success) {
        showToast(
          `Erro ao aprovar #${pedido.id}: ${parsed.data?.error || parsed.errorMessage}`,
          'error'
        );
        return;
      }

      const data = parsed.data;
      const serverOrder = (data.order || data.pedido) as Pedido | undefined;
      const nextSmmStatus: Pedido['status_smm'] =
        data.status_smm === 'Enviado' ||
        data.status_smm === 'Em progresso' ||
        data.status_smm === 'Concluído' ||
        data.status_smm === 'Cancelado' ||
        data.status_smm === 'Parcial' ||
        data.status_smm === 'Erro'
          ? data.status_smm
          : serverOrder?.status_smm || pedido.status_smm || 'Pendente';

      const finalOrderId =
        data.smm_order_id ||
        data.order_id_fornecedor ||
        serverOrder?.order_id_fornecedor ||
        pedido.order_id_fornecedor;
      const finalError =
        data.smm_error || data.mensagem_erro || serverOrder?.mensagem_erro || '';

      if (selectedOrderForModal && selectedOrderForModal.id === pedido.id) {
        setSelectedOrderForModal(
          serverOrder || {
            ...selectedOrderForModal,
            service_id: pkgServiceId,
            payment_status: 'approved',
            status_pagamento: 'Aprovado',
            pix_end_to_end_id: data.pix_end_to_end_id || pixEndToEndId,
            status_smm: nextSmmStatus,
            order_id_fornecedor: finalOrderId,
            smm_order_id: finalOrderId ? String(finalOrderId) : undefined,
            mensagem_erro: nextSmmStatus === 'Erro' ? finalError || undefined : undefined,
            smm_error: nextSmmStatus === 'Erro' ? finalError || undefined : undefined,
            smm_response_log: data.smm_response_log ?? pedido.smm_response_log,
          }
        );
      }

      await reloadPedidos();

      if (data.duplicate_prevented && finalOrderId) {
        showToast(
          `Pix Aprovado (#${pedido.id})! Ordem #${finalOrderId} já havia sido enviada (duplicidade evitada).`,
          'info'
        );
      } else if (nextSmmStatus === 'Enviado' && finalOrderId) {
        showToast(
          `Pix Aprovado (#${pedido.id})! Ordem #${finalOrderId} enviada para Up Mídias.`,
          'success'
        );
      } else if (nextSmmStatus === 'Erro') {
        showToast(
          `Pix Aprovado (#${pedido.id})! Porém a Up Mídias falhou: ${finalError || 'verifique o motivo no pedido'}.`,
          'error'
        );
      } else {
        showToast(
          `Pix Aprovado (#${pedido.id})! Status do fornecedor: SMM Pendente.`,
          'success'
        );
      }
    } catch (err: any) {
      showToast(
        `Erro de rede ao aprovar #${pedido.id}: ${err?.message || 'falha inesperada'}`,
        'error'
      );
    } finally {
      setIsSimulatingPaidId(null);
    }
  };

  // Navigation helpers from Dashboard
  const handleNavigateToCreatePackage = () => {
    setActiveTab('packages');
    setOpenPackageFormOnLoad(true);
  };

  const handleNavigateToSettingsSubTab = (sub: SettingsSubTab) => {
    setSettingsSubTab(sub);
    setActiveTab('settings');
  };

  const handleConfirmLogout = () => {
    setIsLogoutModalOpen(false);
    if (onLogout) {
      onLogout();
    } else {
      onGoToStore();
    }
  };

  const activePackagesCount = packages.filter((p) => p.active).length;
  const pendingOrdersCount = pedidos.filter((p) => p.status_pagamento === 'Pendente' || p.status_smm === 'Pendente').length;

  return (
    <div className="min-h-screen bg-[#070A13] text-slate-100 flex flex-col font-sans">
      {/* 1. Desktop Fixed Left Sidebar (w-72) */}
      <AdminSidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        activePackagesCount={activePackagesCount}
        totalPackagesCount={packages.length}
        pendingOrdersCount={pendingOrdersCount}
        smmBalance={smmConfig.balance || '0.00'}
        smmCurrency={smmConfig.currency || 'BRL'}
        isCheckingBalance={isCheckingBalance}
        onRefreshBalance={handleRefreshSmmBalance}
        onGoToStore={onGoToStore}
        onOpenLogoutModal={() => setIsLogoutModalOpen(true)}
      />

      {/* 2. Mobile Responsive Nav (Header + Drawer + Thumb Quick-Tabs) */}
      <AdminMobileNav
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        activePackagesCount={activePackagesCount}
        totalPackagesCount={packages.length}
        pendingOrdersCount={pendingOrdersCount}
        smmBalance={smmConfig.balance || '0.00'}
        smmCurrency={smmConfig.currency || 'BRL'}
        isCheckingBalance={isCheckingBalance}
        onRefreshAll={() => {
          reloadPedidos();
          handleRefreshSmmBalance();
        }}
        onGoToStore={onGoToStore}
        onOpenLogoutModal={() => setIsLogoutModalOpen(true)}
      />

      {/* 3. Main Content Viewport (Desktop offset with lg:pl-72) */}
      <main className="flex-1 lg:pl-72 w-full max-w-[1600px] mx-auto p-4 sm:p-6 lg:p-8 space-y-6">
        {/* SECTION 1: 📊 Dashboard / Visão Geral */}
        {activeTab === 'dashboard' && (
          <DashboardSection
            pedidos={pedidos}
            packages={packages}
            smmConfig={smmConfig}
            isCheckingSmmBalance={isCheckingBalance}
            onCheckSmmBalance={handleRefreshSmmBalance}
            onNavigateToTab={setActiveTab}
            onNavigateToCreatePackage={handleNavigateToCreatePackage}
            onNavigateToSettingsSubTab={handleNavigateToSettingsSubTab}
            onOpenOrderDetails={(order) => setSelectedOrderForModal(order)}
          />
        )}

        {/* SECTION 2: 📦 Gerenciar Pacotes */}
        {activeTab === 'packages' && (
          <PackagesSection
            packages={packages}
            onSavePackage={onSavePackage}
            onDeletePackage={onDeletePackage}
            onToggleActive={onToggleActive}
            onResetDefaults={onResetDefaults}
            initialOpenForm={openPackageFormOnLoad}
          />
        )}

        {/* SECTION 3: 🛒 Histórico de Pedidos (100% Mobile Optimized Stacked Cards) */}
        {activeTab === 'orders' && (
          <OrdersSection
            pedidos={pedidos}
            isLoading={isLoadingPedidos}
            onReload={reloadPedidos}
            onOpenDetails={(order) => setSelectedOrderForModal(order)}
            onCheckSmmStatus={handleCheckSmmStatus}
            onResendSmm={handleResendSmm}
            onSimulatePaid={handleSimulatePixPaid}
            onSyncAllSmm={handleSyncAllSmm}
            isCheckingSmmId={isCheckingSmmId}
            isResendingSmmId={isResendingSmmId}
            isSimulatingPaidId={isSimulatingPaidId}
            isSyncingAll={isSyncingAllSmm}
          />
        )}

        {/* SECTION 4: ⚙️ Configurações & Chaves */}
        {activeTab === 'settings' && (
          <SettingsSection
            smmConfig={smmConfig}
            onSaveSmmConfig={handleSaveSmmConfig}
            infinitePayConfig={infinitePayConfig}
            onSaveInfinitePayConfig={handleSaveInfinitePayConfig}
            whatsappConfig={whatsappConfig}
            onSaveWhatsappConfig={handleSaveWhatsappConfig}
            supabaseConfig={supabaseConfig}
            onSaveSupabaseConfig={handleSaveSupabaseConfig}
            supabaseSqlSchema={SUPABASE_SQL_SCHEMA}
            initialSubTab={settingsSubTab}
            storageDriver={storageDriver}
            onRequireReauth={onRequireReauth}
          />
        )}
      </main>

      {/* 4. Full Order Details Modal */}
      <OrderDetailsModal
        order={selectedOrderForModal}
        onClose={() => setSelectedOrderForModal(null)}
        onResendSmm={handleResendSmm}
        onCheckSmmStatus={handleCheckSmmStatus}
        onSimulatePaid={handleSimulatePixPaid}
        isResending={isResendingSmmId === selectedOrderForModal?.id}
        isCheckingStatus={isCheckingSmmId === selectedOrderForModal?.id}
        isSimulatingPaid={isSimulatingPaidId === selectedOrderForModal?.id}
      />

      {/* 5. Logout Confirmation Modal */}
      <LogoutConfirmModal
        isOpen={isLogoutModalOpen}
        onClose={() => setIsLogoutModalOpen(false)}
        onConfirm={handleConfirmLogout}
      />
    </div>
  );
};
