import React, { useState, useEffect } from 'react';
import { PackageItem, InfinitePayConfig, Pedido, SmmConfig, SupabaseConfig } from '../types';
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
  // SMM CONFIGURATION & REAL-TIME BALANCE
  // ==========================================
  const [smmConfig, setSmmConfig] = useState<SmmConfig>(getSavedSmmConfig);
  const [isCheckingBalance, setIsCheckingBalance] = useState(false);

  const handleRefreshSmmBalance = async () => {
    if (!smmConfig.apiUrl || !smmConfig.apiKey) {
      showToast('Configure a URL e Chave API Up Mídias na aba de Configurações para consultar o saldo ao vivo.', 'info');
      return;
    }

    setIsCheckingBalance(true);
    try {
      const res = await testSmmConnection(smmConfig.apiUrl, smmConfig.apiKey);
      if (res.success && res.balance) {
        const updated = {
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
      showToast(`Erro ao consultar saldo: ${err.message}`, 'error');
    } finally {
      setIsCheckingBalance(false);
    }
  };

  const handleSaveSmmConfig = (newConfig: SmmConfig) => {
    setSmmConfig(newConfig);
    saveSmmConfig(newConfig);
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
        apiUrl: smmConfig.apiUrl,
        apiKey: smmConfig.apiKey,
        service: pkgServiceId,
        link: formattedTarget.link,
        quantity: pedido.quantidade,
      });

      if (res.success && res.orderId) {
        const updated = await updatePedido(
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
        showToast(
          `Pedido #${pedido.id} enviado para Up Mídias! Ordem #${res.orderId}`,
          'success'
        );
        if (selectedOrderForModal && selectedOrderForModal.id === pedido.id) {
          setSelectedOrderForModal(
            updated || {
              ...selectedOrderForModal,
              service_id: pkgServiceId,
              status_smm: 'Enviado',
              order_id_fornecedor: res.orderId,
              smm_order_status: 'In progress',
              mensagem_erro: undefined,
              smm_response_log: JSON.stringify(res.raw),
            }
          );
        }
        await reloadPedidos();
      } else {
        const errorDetail = res.error || 'Erro retornado pela Up Mídias';
        const updated = await updatePedido(
          pedido.id,
          {
            service_id: pkgServiceId,
            status_smm: 'Erro',
            mensagem_erro: errorDetail,
            smm_response_log: res.raw ? JSON.stringify(res.raw) : undefined,
          },
          pedido
        );
        const financialNote =
          pedido.status_pagamento === 'Aprovado' ? ' (Pix mantido como Aprovado)' : '';
        showToast(`Falha na Up Mídias: ${errorDetail}${financialNote}`, 'error');
        if (selectedOrderForModal && selectedOrderForModal.id === pedido.id) {
          setSelectedOrderForModal(
            updated || {
              ...selectedOrderForModal,
              service_id: pkgServiceId,
              status_smm: 'Erro',
              mensagem_erro: errorDetail,
              smm_response_log: res.raw ? JSON.stringify(res.raw) : selectedOrderForModal.smm_response_log,
            }
          );
        }
        await reloadPedidos();
      }
    } catch (err: any) {
      const errorDetail = err?.message || 'Erro inesperado ao comunicar com Up Mídias';
      await updatePedido(
        pedido.id,
        {
          status_smm: 'Erro',
          mensagem_erro: errorDetail,
        },
        pedido
      );
      showToast(`Erro ao reenviar: ${errorDetail}`, 'error');
      await reloadPedidos();
    } finally {
      setIsResendingSmmId(null);
    }
  };

  // 2. Check SMM order status in real time
  const handleCheckSmmStatus = async (pedido: Pedido) => {
    if (!pedido.order_id_fornecedor) {
      showToast('Este pedido ainda não possui um ID de ordem gerado na Up Mídias.', 'error');
      return;
    }

    setIsCheckingSmmId(pedido.id);
    try {
      const res = await checkSmmOrderStatus({
        apiUrl: smmConfig.apiUrl,
        apiKey: smmConfig.apiKey,
        orderId: pedido.order_id_fornecedor,
        localOrderId: pedido.id,
      });

      if (res.success) {
        showToast(`Status Up Mídias atualizado: ${res.status_smm} (Ordem #${pedido.order_id_fornecedor})`, 'success');
        if (selectedOrderForModal && selectedOrderForModal.id === pedido.id && res.order) {
          setSelectedOrderForModal(res.order);
        }
        await reloadPedidos();
      } else {
        showToast(`Erro na consulta SMM: ${res.error}`, 'error');
      }
    } catch (err: any) {
      showToast(`Falha ao verificar status: ${err.message}`, 'error');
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
        apiUrl: smmConfig.apiUrl,
        apiKey: smmConfig.apiKey,
      });

      if (res.success) {
        showToast(`${res.totalUpdated || 0} pedidos sincronizados com o fornecedor SMM!`, 'success');
        await reloadPedidos();
      } else {
        showToast(`Erro ao sincronizar: ${res.error}`, 'error');
      }
    } catch (err: any) {
      showToast(`Falha na sincronização SMM: ${err.message}`, 'error');
    } finally {
      setIsSyncingAllSmm(false);
    }
  };

  // 4. DEV simulation: Approve Pix payment independently from Up Mídias status
  const handleSimulatePixPaid = async (pedido: Pedido) => {
    setIsSimulatingPaidId(pedido.id);
    showToast(`[DEV] Aprovando pagamento Pix para #${pedido.id}...`, 'info');

    const targetPkg = packages.find((p) => p.id === pedido.pacote_id);
    const pkgServiceId =
      pedido.service_id ||
      targetPkg?.serviceId ||
      (pedido.pacote_categoria === 'seguidores' ? '101' : '102');
    const pixEndToEndId =
      pedido.pix_end_to_end_id ||
      `E3265812020261108${Math.floor(10000000 + Math.random() * 90000000)}`;

    try {
      const res = await fetch('/api/infinitepay/verify-pix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: pedido.id,
          pixEndToEndId,
          serviceId: pkgServiceId,
          dispatchSmm: Boolean(smmConfig.enabled),
          smmConfig: {
            apiUrl: smmConfig.apiUrl,
            apiKey: smmConfig.apiKey,
            enabled: Boolean(smmConfig.enabled),
          },
          order: {
            ...pedido,
            service_id: pkgServiceId,
          },
        }),
      });

      const parsed = await safeParseJsonResponse(res);
      if (!parsed.ok || !parsed.data?.success) {
        showToast(
          `Erro ao aprovar #${pedido.id}: ${parsed.data?.error || parsed.errorMessage}`,
          'error'
        );
        return;
      }

      const data = parsed.data;
      const nextSmmStatus: Pedido['status_smm'] =
        data.status_smm === 'Enviado' ||
        data.status_smm === 'Em progresso' ||
        data.status_smm === 'Concluído' ||
        data.status_smm === 'Cancelado' ||
        data.status_smm === 'Parcial' ||
        data.status_smm === 'Erro'
          ? data.status_smm
          : pedido.status_smm || 'Pendente';

      const updates: Partial<Pedido> = {
        service_id: pkgServiceId,
        status_pagamento: 'Aprovado',
        pix_end_to_end_id: data.pix_end_to_end_id || pixEndToEndId,
        status_smm: nextSmmStatus,
        order_id_fornecedor: data.order_id_fornecedor ?? pedido.order_id_fornecedor,
        mensagem_erro:
          nextSmmStatus === 'Enviado' ? '' : (data.mensagem_erro ?? pedido.mensagem_erro ?? ''),
        smm_response_log: data.smm_response_log ?? pedido.smm_response_log,
      };

      const persisted = await updatePedido(pedido.id, updates, pedido);

      if (selectedOrderForModal && selectedOrderForModal.id === pedido.id) {
        setSelectedOrderForModal(
          persisted || {
            ...selectedOrderForModal,
            ...updates,
            mensagem_erro: updates.mensagem_erro || undefined,
          }
        );
      }

      await reloadPedidos();

      if (nextSmmStatus === 'Enviado') {
        showToast(
          `Pix Aprovado (#${pedido.id})! Ordem #${updates.order_id_fornecedor} enviada para Up Mídias.`,
          'success'
        );
      } else if (nextSmmStatus === 'Erro') {
        showToast(
          `Pix Aprovado (#${pedido.id})! Porém a Up Mídias falhou: ${data.mensagem_erro || 'verifique o motivo no pedido'}.`,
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
        smmBalance={smmConfig.balance || '148.50'}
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
        smmBalance={smmConfig.balance || '148.50'}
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

        {/* SECTION 4: ⚙️ Configurações & Chaves (4 Blocks) */}
        {activeTab === 'settings' && (
          <SettingsSection
            smmConfig={smmConfig}
            onSaveSmmConfig={handleSaveSmmConfig}
            infinitePayConfig={infinitePayConfig}
            onSaveInfinitePayConfig={onUpdateInfinitePayConfig}
            supabaseConfig={supabaseConfig}
            onSaveSupabaseConfig={handleSaveSupabaseConfig}
            supabaseSqlSchema={SUPABASE_SQL_SCHEMA}
            initialSubTab={settingsSubTab}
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
