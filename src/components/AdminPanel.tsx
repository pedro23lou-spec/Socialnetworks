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
  // 1. Re-send order to SMM provider
  const handleResendSmm = async (pedido: Pedido) => {
    setIsResendingSmmId(pedido.id);
    showToast(`Enviando pedido ${pedido.id} para Up Mídias...`, 'info');

    try {
      const targetPkg = packages.find((p) => p.id === pedido.pacote_id);
      const pkgServiceId = pedido.service_id || targetPkg?.serviceId || (pedido.pacote_categoria === 'seguidores' ? '101' : '102');

      const cleanUser = pedido.cliente_instagram?.replace(/^@/, '') || 'cliente';
      const targetLink = pedido.pacote_categoria === 'seguidores'
        ? `https://instagram.com/${cleanUser}`
        : `https://instagram.com/p/preview-${cleanUser}`;

      const res = await sendOrderToSmm({
        apiUrl: smmConfig.apiUrl,
        apiKey: smmConfig.apiKey,
        service: pkgServiceId,
        link: targetLink,
        quantity: pedido.quantidade,
      });

      if (res.success && res.orderId) {
        await updatePedido(pedido.id, {
          status_smm: 'Enviado',
          order_id_fornecedor: res.orderId,
          mensagem_erro: undefined,
          smm_response_log: JSON.stringify(res.raw),
        });
        showToast(`Pedido ${pedido.id} reenviado com sucesso! Ordem SMM #${res.orderId}`, 'success');
        await reloadPedidos();
        if (selectedOrderForModal && selectedOrderForModal.id === pedido.id) {
          setSelectedOrderForModal({
            ...selectedOrderForModal,
            status_smm: 'Enviado',
            order_id_fornecedor: res.orderId,
          });
        }
      } else {
        await updatePedido(pedido.id, {
          status_smm: 'Erro',
          mensagem_erro: res.error || 'Erro retornado pela Up Mídias',
          smm_response_log: JSON.stringify(res.raw),
        });
        showToast(`Falha ao reenviar: ${res.error || 'Erro SMM'}`, 'error');
        await reloadPedidos();
      }
    } catch (err: any) {
      showToast(`Erro ao reenviar: ${err.message}`, 'error');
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

  // 4. DEV simulation: Approve Pix payment instantly for test orders
  const handleSimulatePixPaid = async (pedido: Pedido) => {
    setIsSimulatingPaidId(pedido.id);
    showToast(`[DEV] Simulando aprovação de pagamento Pix para #${pedido.id}...`, 'info');

    try {
      const res = await fetch('/api/infinitepay/verify-pix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: pedido.id,
          pixEndToEndId: pedido.pix_end_to_end_id || `E3265812020261108${Math.floor(10000000 + Math.random() * 90000000)}`,
        }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        showToast(`[DEV] Pedido #${pedido.id} aprovado com sucesso!`, 'success');
        if (selectedOrderForModal && selectedOrderForModal.id === pedido.id) {
          setSelectedOrderForModal({
            ...selectedOrderForModal,
            status_pagamento: 'Aprovado',
          });
        }
        await reloadPedidos();
      } else {
        showToast(`Erro ao aprovar: ${data.error || 'Falha'}`, 'error');
      }
    } catch (err: any) {
      showToast(`Erro ao aprovar: ${err.message}`, 'error');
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
