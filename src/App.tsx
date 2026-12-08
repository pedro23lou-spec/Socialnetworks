import React, { useState, useEffect } from 'react';
import { PackageItem, PackageCategory, InfinitePayConfig } from './types';
import { DEFAULT_PACKAGES } from './data/defaultPackages';
import { ToastProvider, useToast } from './components/Toast';
import { Header } from './components/Header';
import { HeroSection } from './components/HeroSection';
import { PackageShowcase } from './components/PackageShowcase';
import { CheckoutModal } from './components/CheckoutModal';
import { SocialProofAndTrust } from './components/SocialProofAndTrust';
import { FaqSection } from './components/FaqSection';
import { Footer } from './components/Footer';
import { AdminPanel } from './components/AdminPanel';
import { AdminLoginView } from './components/AdminLoginView';
import { SuccessPage } from './components/SuccessPage';
import { WhatsAppFloatingButton } from './components/WhatsAppFloatingButton';
import { logoutAdminSession } from './services/adminAuthService';

const STORAGE_KEY = 'social_networks_packages_v3';
const INFINITEPAY_STORAGE_KEY = 'social_networks_infinitepay_v1';
const ADMIN_AUTH_SESSION_KEY = 'social_adm_session';
const ADMIN_AUTH_TOKEN = 'authenticated';

const DEFAULT_INFINITEPAY_CONFIG: InfinitePayConfig = {
  merchantName: 'Social Networks',
  handle: 'socialnetworks',
  pixKey: '45.123.456/0001-90',
  pixKeyType: 'cnpj',
  apiKey: 'inf_live_89a72b14c3e809df',
  webhookSecret: 'whsec_98214fa76bc1209e',
  paymentLinkUrl: 'https://link.infinitepay.io/socialnetworks',
  checkoutMode: 'modal_qr',
  autoVerifyEnabled: true,
  autoVerifySeconds: 12,
  enabled: true,
};

// Exclusive case-insensitive admin route matcher (/adm, /Adm, /ADM, /adm/)
function isAdmRoutePath(): boolean {
  if (typeof window === 'undefined') return false;
  const normalizedPath = window.location.pathname.toLowerCase().replace(/\/+$/, '');
  return normalizedPath === '/adm' || normalizedPath.startsWith('/adm/');
}

function hasValidAdminSession(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return sessionStorage.getItem(ADMIN_AUTH_SESSION_KEY) === ADMIN_AUTH_TOKEN;
  } catch {
    return false;
  }
}

function MainApp() {
  const { showToast } = useToast();

  // Initialize packages from LocalStorage or default fallback
  const [packages, setPackages] = useState<PackageItem[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch {
      // Fallback
    }
    return DEFAULT_PACKAGES;
  });

  // Save packages to LocalStorage on changes
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(packages));
    } catch {
      // Ignore storage errors
    }
  }, [packages]);

  // InfinitePay Gateway Config State
  const [infinitePayConfig, setInfinitePayConfig] = useState<InfinitePayConfig>(() => {
    try {
      const saved = localStorage.getItem(INFINITEPAY_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') {
          const cleanH = String(parsed.handle || 'socialnetworks').replace(/[$@]/g, '').trim() || 'socialnetworks';
          return { ...DEFAULT_INFINITEPAY_CONFIG, ...parsed, handle: cleanH };
        }
      }
    } catch {
      // Fallback
    }
    return DEFAULT_INFINITEPAY_CONFIG;
  });

  // Save InfinitePay config to LocalStorage on changes
  useEffect(() => {
    try {
      localStorage.setItem(INFINITEPAY_STORAGE_KEY, JSON.stringify(infinitePayConfig));
    } catch {
      // Ignore
    }
  }, [infinitePayConfig]);

  // Customer Success Page Route Detection (/sucesso?order_id=...)
  const [isSuccessRoute, setIsSuccessRoute] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const p = window.location.pathname;
      const s = window.location.search;
      return p === '/sucesso' || p.startsWith('/sucesso') || s.includes('view=sucesso') || s.includes('order_id=');
    }
    return false;
  });

  // Admin Session Authentication (stored in sessionStorage so closing the tab expires it)
  const [isAdminAuthenticated, setIsAdminAuthenticated] = useState<boolean>(() => hasValidAdminSession());

  // Exclusive Admin Route Detection (/adm - case-insensitive)
  const [isAdminRoute, setIsAdminRoute] = useState<boolean>(() => isAdmRoutePath());

  // Route listener for popstate & client path updates
  useEffect(() => {
    const checkRoute = () => {
      const p = window.location.pathname.toLowerCase().replace(/\/+$/, '');
      const s = window.location.search;

      const isSucc = p === '/sucesso' || p.startsWith('/sucesso/') || s.includes('view=sucesso') || s.includes('order_id=');
      setIsSuccessRoute(isSucc);

      const isAdm = isAdmRoutePath();
      setIsAdminRoute(isAdm);
      setIsAdminAuthenticated(hasValidAdminSession());
    };

    window.addEventListener('popstate', checkRoute);
    return () => window.removeEventListener('popstate', checkRoute);
  }, []);

  // Client view category filter: 'all' | 'seguidores' | 'curtidas' | 'views'
  const [selectedCategory, setSelectedCategory] = useState<PackageCategory | 'all'>('all');

  // Checkout Modal State
  const [checkoutPackage, setCheckoutPackage] = useState<PackageItem | null>(null);
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);

  // Package handlers for Admin
  const handleSavePackage = (newOrUpdatedPkg: PackageItem) => {
    setPackages((prev) => {
      const exists = prev.some((p) => p.id === newOrUpdatedPkg.id);
      if (exists) {
        return prev.map((p) => (p.id === newOrUpdatedPkg.id ? newOrUpdatedPkg : p));
      }
      return [newOrUpdatedPkg, ...prev];
    });
  };

  const handleDeletePackage = (id: string) => {
    setPackages((prev) => prev.filter((p) => p.id !== id));
  };

  const handleToggleActive = (id: string) => {
    setPackages((prev) =>
      prev.map((p) => (p.id === id ? { ...p, active: !p.active } : p))
    );
  };

  const handleResetDefaults = () => {
    setPackages(DEFAULT_PACKAGES);
    showToast('Pacotes restaurados para os padrões de Seguidores, Curtidas e Views!', 'info');
  };

  // Checkout handlers
  const handleBuyPackage = (item: PackageItem) => {
    setCheckoutPackage(item);
    setIsCheckoutOpen(true);
  };

  const handleCloseCheckout = () => {
    setIsCheckoutOpen(false);
    setCheckoutPackage(null);
  };

  // Admin authentication handlers
  const handleAdminLoginSuccess = () => {
    try {
      sessionStorage.setItem(ADMIN_AUTH_SESSION_KEY, ADMIN_AUTH_TOKEN);
    } catch {
      // storage unavailable
    }
    if (hasValidAdminSession()) {
      setIsAdminAuthenticated(true);
      showToast('Bem-vindo ao Painel Administrativo!', 'success');
    } else {
      setIsAdminAuthenticated(false);
      showToast('Não foi possível iniciar a sessão no navegador. Verifique se o armazenamento de sessão está habilitado.', 'error');
    }
  };

  const handleAdminLogout = () => {
    void logoutAdminSession();
    try {
      sessionStorage.removeItem(ADMIN_AUTH_SESSION_KEY);
    } catch {
      // storage fallback
    }
    setIsAdminAuthenticated(false);
    setIsAdminRoute(false);
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', '/');
    }
    showToast('Sessão encerrada com sucesso.', 'info');
  };

  const handleRequireReauth = () => {
    void logoutAdminSession();
    try {
      sessionStorage.removeItem(ADMIN_AUTH_SESSION_KEY);
    } catch {
      // storage fallback
    }
    setIsAdminAuthenticated(false);
    setIsAdminRoute(true);
    showToast('Faça login novamente para confirmar a alteração de credenciais.', 'info');
  };

  const handleGoToStore = () => {
    setIsAdminRoute(false);
    setIsSuccessRoute(false);
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', '/');
    }
  };

  // 1. Authenticated Admin View: strictly requires valid sessionStorage token
  if (isAdminRoute && isAdminAuthenticated && hasValidAdminSession()) {
    return (
      <div className="min-h-screen bg-[#070A13] text-slate-100 font-sans selection:bg-purple-500/30 selection:text-purple-200">
        <AdminPanel
          packages={packages}
          onSavePackage={handleSavePackage}
          onDeletePackage={handleDeletePackage}
          onToggleActive={handleToggleActive}
          onResetDefaults={handleResetDefaults}
          onGoToStore={handleGoToStore}
          onLogout={handleAdminLogout}
          onRequireReauth={handleRequireReauth}
          infinitePayConfig={infinitePayConfig}
          onUpdateInfinitePayConfig={setInfinitePayConfig}
        />
      </div>
    );
  }

  // 2. Client Store / Login View
  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100 flex flex-col font-sans selection:bg-purple-500/30 selection:text-purple-200">
      
      {/* Global Header (100% limpo, sem botões de ADM) */}
      <Header onGoHome={handleGoToStore} />

      {/* Main Content Area */}
      <main className="flex-1">
        {isSuccessRoute ? (
          /* ================= PÁGINA DE SUCESSO PÓS-PAGAMENTO (/sucesso) ================= */
          <div className="animate-in fade-in duration-300">
            <SuccessPage onGoHome={handleGoToStore} />
          </div>
        ) : isAdminRoute ? (
          /* ================= LOGIN ADMINISTRATIVO EXCLUSIVO (/adm) ================= */
          <AdminLoginView
            onLoginSuccess={handleAdminLoginSuccess}
            onGoToStore={handleGoToStore}
          />
        ) : (
          /* ================= VISÃO DO CLIENTE (LANDING PAGE 100% LIMPA) ================= */
          <div className="animate-in fade-in duration-300">
            {/* Hero Section */}
            <HeroSection
              selectedCategory={selectedCategory}
              onSelectCategory={setSelectedCategory}
            />

            {/* Vitrine de Pacotes Dinâmicos (Sem botões ADM) */}
            <PackageShowcase
              packages={packages}
              selectedCategory={selectedCategory}
              onSelectCategory={setSelectedCategory}
              onBuyPackage={handleBuyPackage}
              onResetFilters={() => setSelectedCategory('all')}
            />

            {/* Prova Social, Estatísticas & Selos de Segurança */}
            <SocialProofAndTrust />

            {/* FAQ Accordion */}
            <FaqSection />
          </div>
        )}
      </main>

      {/* Global Footer (100% Limpo sem links de ADM) */}
      <Footer />

      {/* Checkout Modal with InfinitePay Pix */}
      <CheckoutModal
        packageItem={checkoutPackage}
        isOpen={isCheckoutOpen}
        onClose={handleCloseCheckout}
        infinitePayConfig={infinitePayConfig}
      />

      {/* Botão Flutuante do WhatsApp com balão temporário "Chamar suporte" */}
      {!isAdminRoute && <WhatsAppFloatingButton />}
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <MainApp />
    </ToastProvider>
  );
}

