import React from 'react';
import { PackageItem } from '../types';
import { Clock, ArrowRight } from 'lucide-react';

interface PackageCardProps {
  packageItem: PackageItem;
  onBuy: (packageItem: PackageItem) => void;
}

export const PackageCard: React.FC<PackageCardProps> = ({ packageItem, onBuy }) => {
  const getCategoryMeta = () => {
    switch (packageItem.category) {
      case 'seguidores':
        return {
          label: 'Seguidores',
          unit: 'seguidores',
          textColor: 'text-purple-400',
        };
      case 'curtidas':
        return {
          label: 'Curtidas',
          unit: 'curtidas',
          textColor: 'text-pink-400',
        };
      case 'views':
        return {
          label: 'Views',
          unit: 'views',
          textColor: 'text-cyan-400',
        };
      default:
        return {
          label: 'Engajamento',
          unit: 'unid.',
          textColor: 'text-purple-400',
        };
    }
  };

  const cat = getCategoryMeta();
  const isBestSeller = packageItem.highlightTag?.toLowerCase().includes('mais vendido');
  const hasDiscount = Boolean(
    packageItem.originalPrice && packageItem.originalPrice > packageItem.price
  );
  const discountPercent =
    hasDiscount && packageItem.originalPrice
      ? Math.round(
          ((packageItem.originalPrice - packageItem.price) / packageItem.originalPrice) * 100
        )
      : null;

  return (
    <article
      className={`group flex flex-col justify-between rounded-xl p-4 sm:p-5 border transition-all duration-200 hover:-translate-y-0.5 ${
        isBestSeller
          ? 'bg-gradient-to-b from-purple-950/35 to-[#0F1424] border-purple-500/60 hover:border-purple-400/80'
          : 'bg-[#0F1424] border-slate-800/90 hover:border-purple-500/50'
      }`}
    >
      {/* Top Info: quiet metadata, quantity, name, short delivery window */}
      <div>
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className={`font-semibold whitespace-nowrap ${cat.textColor}`}>
            {cat.label}
          </span>
          {packageItem.highlightTag && (
            <span
              className={`text-[11px] font-semibold truncate ${
                isBestSeller ? 'text-purple-300' : 'text-slate-400'
              }`}
            >
              {packageItem.highlightTag}
            </span>
          )}
        </div>

        <div className="mt-2.5 flex items-baseline gap-1.5">
          <span className="text-2xl sm:text-[26px] font-extrabold text-white tracking-tight font-mono tabular-nums leading-none">
            {packageItem.quantity.toLocaleString('pt-BR')}
          </span>
          <span className="text-xs font-medium text-slate-400">{cat.unit}</span>
        </div>

        <h2 className="mt-1.5 text-sm font-semibold text-slate-200 group-hover:text-white transition-colors leading-snug truncate">
          {packageItem.name}
        </h2>

        <div className="mt-2 flex items-center gap-1.5 text-xs text-slate-400">
          <Clock className="w-3.5 h-3.5 text-purple-400 shrink-0" />
          <span className="truncate">Início em {packageItem.deliveryTime}</span>
        </div>
      </div>

      {/* Bottom Price & Buy CTA */}
      <div className="mt-4 pt-3.5 border-t border-slate-800/80">
        <div className="min-h-[18px] flex items-center gap-2 text-xs">
          {hasDiscount && packageItem.originalPrice && (
            <>
              <span className="text-slate-500 line-through font-mono tabular-nums">
                R$ {packageItem.originalPrice.toFixed(2).replace('.', ',')}
              </span>
              {discountPercent !== null && discountPercent > 0 && (
                <span className="text-emerald-400 font-semibold font-mono tabular-nums">
                  -{discountPercent}%
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex items-baseline justify-between gap-2 mt-0.5">
          <div className="flex items-baseline gap-1">
            <span className="text-xs font-semibold text-slate-400">R$</span>
            <span className="text-2xl font-extrabold text-white tracking-tight font-mono tabular-nums">
              {packageItem.price.toFixed(2).replace('.', ',')}
            </span>
          </div>
          <span className="text-[11px] text-slate-400 whitespace-nowrap">via Pix</span>
        </div>

        <button
          type="button"
          onClick={() => onBuy(packageItem)}
          className="mt-3 w-full min-h-[42px] flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-lg font-bold text-sm text-slate-950 bg-emerald-400 hover:bg-emerald-300 active:scale-[0.99] transition-all duration-150 cursor-pointer whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
        >
          <span>Comprar agora</span>
          <ArrowRight className="w-4 h-4 shrink-0 transition-transform duration-150 group-hover:translate-x-0.5" />
        </button>
      </div>
    </article>
  );
};
