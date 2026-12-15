import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Banknote,
  Check,
  Copy,
  CreditCard,
  History,
  Menu,
  Minus,
  Package,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  ShoppingCart,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatCLP, formatDateTime, formatShortDate } from '../lib/format';
import type {
  Pack,
  POSDocumentType,
  POSPaymentMethod,
  POSSale,
  SKU,
} from '../types';

interface PosViewProps {
  skus: SKU[];
  packs: Pack[];
  posSales: POSSale[];
  userRole?: 'admin' | 'operador';
  loadingData?: boolean;
  onOpenModules?: () => void;
  onRefresh: () => Promise<void>;
}

interface CartSelectionLine {
  ruleId?: string;
  skuId: string;
  skuCode: string;
  brand: string;
  name: string;
  flavor: string;
  weightGrams: number;
  quantity: number;
}

interface CartItem {
  id: string;
  itemType: 'sku' | 'pack';
  skuId?: string;
  packId?: string;
  itemCode: string;
  itemName: string;
  subtitle: string;
  catalogPriceCLP: number;
  unitPriceCLP: number;
  quantity: number;
  autoFill?: boolean;
  selections?: CartSelectionLine[];
}

const PAYMENT_OPTIONS: Array<{
  id: POSPaymentMethod;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'efectivo', label: 'Efectivo', icon: Banknote },
  { id: 'tarjeta', label: 'Tarjeta', icon: CreditCard },
  { id: 'transferencia', label: 'Transf.', icon: Smartphone },
  { id: 'webpay', label: 'Webpay', icon: CreditCard },
];

const PAYMENT_LABELS: Record<POSPaymentMethod, string> = {
  efectivo: 'Efectivo',
  tarjeta: 'Tarjeta Débito / Crédito',
  transferencia: 'Transferencia Bancaria',
  webpay: 'Webpay',
};

const DOC_LABELS: Record<POSDocumentType, string> = {
  boleta: 'Boleta Electrónica / SII',
  comprobante_interno: 'Comprobante Interno',
};

function matchesPackRuleClient(
  sku: Pick<SKU, 'id' | 'brand' | 'category'>,
  rule: Pack['resolvedRules'][number]
): boolean {
  if (rule.ruleType === 'sku') {
    return Boolean(rule.skuId && sku.id === rule.skuId);
  }
  const allowed = rule.allowedSkuIds ?? [];
  if (rule.ruleType === 'custom') {
    return allowed.includes(sku.id);
  }
  if (allowed.length > 0 && !allowed.includes(sku.id)) {
    return false;
  }
  const targets = (
    rule.matchValues && rule.matchValues.length > 0
      ? rule.matchValues
      : rule.matchValue
        ? [rule.matchValue]
        : []
  )
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);

  if (targets.length === 0) return false;
  if (rule.ruleType === 'brand') {
    return targets.includes(sku.brand.trim().toLowerCase());
  }
  return targets.includes(sku.category.trim().toLowerCase());
}

export const PosView: React.FC<PosViewProps> = ({
  skus,
  packs,
  posSales,
  userRole = 'operador',
  loadingData = false,
  onOpenModules,
  onRefresh,
}) => {
  const isAdmin = userRole === 'admin';
  const [posTab, setPosTab] = useState<'terminal' | 'history'>('terminal');
  const [mobilePane, setMobilePane] = useState<'catalog' | 'ticket'>('catalog');
  const [search, setSearch] = useState('');
  const [catalogType, setCatalogType] = useState<'all' | 'skus' | 'packs'>('all');
  const [brandFilter, setBrandFilter] = useState<string>('Todas');

  const [cart, setCart] = useState<CartItem[]>([]);
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});
  const [documentType, setDocumentType] = useState<POSDocumentType>('boleta');
  const [customerName, setCustomerName] = useState('');
  const [discountInput, setDiscountInput] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<POSPaymentMethod>('efectivo');
  const [cashReceivedInput, setCashReceivedInput] = useState<string>('');
  const [notes, setNotes] = useState('');
  const [showNoteInput, setShowNoteInput] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [posError, setPosError] = useState<string | null>(null);
  const [receiptSale, setReceiptSale] = useState<POSSale | null>(null);
  const [copiedReceipt, setCopiedReceipt] = useState(false);

  // Modal selector de sabores para packs desde POS
  const [configuringPack, setConfiguringPack] = useState<Pack | null>(null);
  const [packQty, setPackQty] = useState(1);
  const [packSelections, setPackSelections] = useState<Record<string, Record<string, number>>>({});
  const [packModalError, setPackModalError] = useState<string | null>(null);

  // Historial POS
  const [historySearch, setHistorySearch] = useState('');
  const [voidConfirmId, setVoidConfirmId] = useState<string | null>(null);
  const [voidingId, setVoidingId] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const cartListRef = useRef<HTMLDivElement>(null);
  const prevCartLenRef = useRef(0);

  useEffect(() => {
    if (cart.length > prevCartLenRef.current && cartListRef.current) {
      cartListRef.current.scrollTo({
        top: cartListRef.current.scrollHeight,
        behavior: 'smooth',
      });
    }
    prevCartLenRef.current = cart.length;
  }, [cart.length]);

  useEffect(() => {
    if (!configuringPack && !receiptSale) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (configuringPack) setConfiguringPack(null);
        else if (receiptSale) setReceiptSale(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [configuringPack, receiptSale]);

  const brands = useMemo(() => {
    const set = new Set(skus.map((s) => s.brand));
    return ['Todas', ...Array.from(set).sort()];
  }, [skus]);

  // Calcular disponibilidad remanente en tiempo real considerando lo que ya está en el carro (SKUs + Packs FEFO + Packs manuales)
  const remainingBySkuId = useMemo(() => {
    const rem = new Map<string, number>();
    for (const s of skus) {
      rem.set(s.id, Math.max(0, s.stockDisponible));
    }

    const fefoSkus = skus
      .slice()
      .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt) || a.id.localeCompare(b.id));

    for (const line of cart) {
      if (line.itemType === 'sku' && line.skuId) {
        rem.set(line.skuId, Math.max(0, (rem.get(line.skuId) ?? 0) - line.quantity));
      } else if (line.itemType === 'pack' && line.packId) {
        if (!line.autoFill && line.selections && line.selections.length > 0) {
          for (const sel of line.selections) {
            rem.set(sel.skuId, Math.max(0, (rem.get(sel.skuId) ?? 0) - sel.quantity));
          }
        } else {
          const pack = packs.find((p) => p.id === line.packId);
          if (!pack) continue;
          for (const rule of pack.resolvedRules) {
            let needed = rule.requiredQty * line.quantity;
            if (rule.ruleType === 'sku' && rule.skuId) {
              rem.set(rule.skuId, Math.max(0, (rem.get(rule.skuId) ?? 0) - needed));
            } else {
              for (const cand of fefoSkus) {
                if (needed <= 0) break;
                if (!matchesPackRuleClient(cand, rule)) continue;
                const cur = rem.get(cand.id) ?? 0;
                if (cur <= 0) continue;
                const take = Math.min(cur, needed);
                rem.set(cand.id, cur - take);
                needed -= take;
              }
            }
          }
        }
      }
    }

    return rem;
  }, [cart, skus, packs]);

  const remainingPacksByPackId = useMemo(() => {
    const map = new Map<string, number>();
    for (const pack of packs) {
      if (!pack.active || pack.resolvedRules.length === 0) {
        map.set(pack.id, 0);
        continue;
      }
      let minPacks = Number.MAX_SAFE_INTEGER;
      for (const rule of pack.resolvedRules) {
        const pool = rule.matchingSkus.reduce(
          (acc, m) => acc + Math.max(0, remainingBySkuId.get(m.skuId) ?? 0),
          0
        );
        const possible = rule.requiredQty > 0 ? Math.floor(pool / rule.requiredQty) : 0;
        if (possible < minPacks) minPacks = possible;
      }
      map.set(pack.id, minPacks === Number.MAX_SAFE_INTEGER ? 0 : minPacks);
    }
    return map;
  }, [packs, remainingBySkuId]);

  const skuQtyInCart = useMemo(() => {
    const counts = new Map<string, number>();
    for (const it of cart) {
      if (it.itemType === 'sku' && it.skuId) {
        counts.set(it.skuId, (counts.get(it.skuId) ?? 0) + it.quantity);
      }
    }
    return counts;
  }, [cart]);

  const activePacksCount = useMemo(() => packs.filter((p) => p.active).length, [packs]);

  const filteredSKUs = useMemo(() => {
    if (catalogType === 'packs') return [];
    const q = search.trim().toLowerCase();
    return skus
      .filter((s) => {
        if (!s.active) return false;
        if (brandFilter !== 'Todas' && s.brand !== brandFilter) return false;
        if (!q) return true;
        return (
          s.skuCode.toLowerCase().includes(q) ||
          s.brand.toLowerCase().includes(q) ||
          s.name.toLowerCase().includes(q) ||
          s.flavor.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aRem = remainingBySkuId.get(a.id) ?? 0;
        const bRem = remainingBySkuId.get(b.id) ?? 0;
        if (aRem > 0 && bRem === 0) return -1;
        if (aRem === 0 && bRem > 0) return 1;
        return `${a.brand} ${a.name} ${a.flavor}`.localeCompare(`${b.brand} ${b.name} ${b.flavor}`);
      });
  }, [skus, search, brandFilter, catalogType, remainingBySkuId]);

  const filteredPacks = useMemo(() => {
    if (catalogType === 'skus' || brandFilter !== 'Todas') return [];
    const q = search.trim().toLowerCase();
    return packs
      .filter((p) => {
        if (!p.active) return false;
        if (!q) return true;
        return (
          p.packCode.toLowerCase().includes(q) ||
          p.name.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aRem = remainingPacksByPackId.get(a.id) ?? 0;
        const bRem = remainingPacksByPackId.get(b.id) ?? 0;
        if (aRem > 0 && bRem === 0) return -1;
        if (aRem === 0 && bRem > 0) return 1;
        return a.name.localeCompare(b.name);
      });
  }, [packs, search, brandFilter, catalogType, remainingPacksByPackId]);

  const subtotalCLP = useMemo(
    () => cart.reduce((acc, item) => acc + item.unitPriceCLP * item.quantity, 0),
    [cart]
  );

  const discountCLP = useMemo(() => {
    const parsed = Math.max(0, Math.round(Number(discountInput) || 0));
    return Math.min(subtotalCLP, parsed);
  }, [discountInput, subtotalCLP]);

  const totalCLP = Math.max(0, subtotalCLP - discountCLP);

  const cashReceivedCLP = useMemo(() => {
    if (paymentMethod !== 'efectivo') return totalCLP;
    if (cashReceivedInput.trim() === '') return totalCLP;
    return Math.max(0, Math.round(Number(cashReceivedInput) || 0));
  }, [paymentMethod, cashReceivedInput, totalCLP]);

  const changeCLP = paymentMethod === 'efectivo' ? cashReceivedCLP - totalCLP : 0;

  const todayStats = useMemo(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const todayPrefix = `${y}-${m}-${d}`;
    let count = 0;
    let total = 0;
    for (const s of posSales) {
      if (s.status !== 'completada') continue;
      if (s.createdAt.slice(0, 10) === todayPrefix) {
        count += 1;
        total += s.totalCLP;
      }
    }
    return { count, total };
  }, [posSales]);

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return posSales;
    return posSales.filter(
      (s) =>
        s.saleNumber.toLowerCase().includes(q) ||
        s.customerName.toLowerCase().includes(q) ||
        s.paymentMethod.toLowerCase().includes(q) ||
        s.items.some((it) => it.itemName.toLowerCase().includes(q))
    );
  }, [posSales, historySearch]);

  const addSkuToCart = (sku: SKU) => {
    setPosError(null);
    const rem = remainingBySkuId.get(sku.id) ?? 0;
    if (rem <= 0) {
      setPosError(`Sin stock disponible para ${sku.brand} ${sku.name} (${sku.flavor}).`);
      return;
    }

    setCart((prev) => {
      const existingIdx = prev.findIndex(
        (it) =>
          it.itemType === 'sku' &&
          it.skuId === sku.id &&
          it.unitPriceCLP === it.catalogPriceCLP
      );
      if (existingIdx >= 0) {
        return prev.map((it, idx) =>
          idx === existingIdx ? { ...it, quantity: it.quantity + 1 } : it
        );
      }
      return [
        ...prev,
        {
          id: `line-${crypto.randomUUID().slice(0, 8)}`,
          itemType: 'sku',
          skuId: sku.id,
          itemCode: sku.skuCode,
          itemName: `${sku.brand} ${sku.name}`,
          subtitle: `${sku.flavor} · ${sku.weightGrams}g · ${sku.skuCode}`,
          catalogPriceCLP: sku.salePriceCLP,
          unitPriceCLP: sku.salePriceCLP,
          quantity: 1,
        },
      ];
    });
  };

  const addPackAutoToCart = (pack: Pack) => {
    setPosError(null);
    const rem = remainingPacksByPackId.get(pack.id) ?? 0;
    if (rem <= 0) {
      setPosError(`No hay stock suficiente para armar ${pack.name}.`);
      return;
    }

    setCart((prev) => {
      const existingIdx = prev.findIndex(
        (it) =>
          it.itemType === 'pack' &&
          it.packId === pack.id &&
          it.autoFill === true &&
          it.unitPriceCLP === it.catalogPriceCLP
      );
      if (existingIdx >= 0) {
        return prev.map((it, idx) =>
          idx === existingIdx ? { ...it, quantity: it.quantity + 1 } : it
        );
      }
      return [
        ...prev,
        {
          id: `line-${crypto.randomUUID().slice(0, 8)}`,
          itemType: 'pack',
          packId: pack.id,
          itemCode: pack.packCode,
          itemName: pack.name,
          subtitle: `Pack ${pack.packCode} · Surtido automático FEFO`,
          catalogPriceCLP: pack.salePriceCLP,
          unitPriceCLP: pack.salePriceCLP,
          quantity: 1,
          autoFill: true,
        },
      ];
    });
  };

  const openPackConfigModal = (pack: Pack) => {
    setPackModalError(null);
    setConfiguringPack(pack);
    setPackQty(1);
    const initial: Record<string, Record<string, number>> = {};
    for (const rule of pack.resolvedRules) {
      if (rule.ruleType === 'sku' && rule.skuId) {
        initial[rule.id] = { [rule.skuId]: rule.requiredQty };
      } else {
        initial[rule.id] = {};
      }
    }
    setPackSelections(initial);
  };

  const handleConfirmConfiguredPack = () => {
    if (!configuringPack) return;
    setPackModalError(null);

    const selLines: CartSelectionLine[] = [];
    const skuNeed = new Map<string, number>();

    for (const rule of configuringPack.resolvedRules) {
      const expected = rule.requiredQty * packQty;
      const ruleMap = packSelections[rule.id] || {};
      let sum = 0;

      if (rule.ruleType === 'sku' && rule.skuId) {
        const match = rule.matchingSkus.find((m) => m.skuId === rule.skuId);
        if (!match) {
          setPackModalError(`Falta producto fijo para regla ${rule.label || rule.matchValue}.`);
          return;
        }
        sum = expected;
        skuNeed.set(match.skuId, (skuNeed.get(match.skuId) ?? 0) + expected);
        selLines.push({
          ruleId: rule.id,
          skuId: match.skuId,
          skuCode: match.skuCode,
          brand: match.brand,
          name: match.name,
          flavor: match.flavor,
          weightGrams: match.weightGrams,
          quantity: expected,
        });
      } else {
        for (const [skuId, q] of Object.entries(ruleMap)) {
          if (!q || q <= 0) continue;
          const match = rule.matchingSkus.find((m) => m.skuId === skuId);
          if (!match) continue;
          sum += q;
          skuNeed.set(skuId, (skuNeed.get(skuId) ?? 0) + q);
          selLines.push({
            ruleId: rule.id,
            skuId: match.skuId,
            skuCode: match.skuCode,
            brand: match.brand,
            name: match.name,
            flavor: match.flavor,
            weightGrams: match.weightGrams,
            quantity: q,
          });
        }
      }

      if (sum !== expected) {
        setPackModalError(
          `En "${rule.label || rule.matchValue}" debes completar exactamente ${expected} unidades (llevas ${sum}).`
        );
        return;
      }
    }

    for (const [skuId, needed] of skuNeed.entries()) {
      const avail = remainingBySkuId.get(skuId) ?? 0;
      if (avail < needed) {
        const skuObj = skus.find((s) => s.id === skuId);
        setPackModalError(
          `Stock insuficiente para ${skuObj ? `${skuObj.brand} ${skuObj.flavor}` : skuId}: disponible ${avail}, solicitado ${needed}.`
        );
        return;
      }
    }

    setCart((prev) => [
      ...prev,
      {
        id: `line-${crypto.randomUUID().slice(0, 8)}`,
        itemType: 'pack',
        packId: configuringPack.id,
        itemCode: configuringPack.packCode,
        itemName: configuringPack.name,
        subtitle: `Pack ${configuringPack.packCode} · Sabores elegidos`,
        catalogPriceCLP: configuringPack.salePriceCLP,
        unitPriceCLP: configuringPack.salePriceCLP,
        quantity: packQty,
        autoFill: false,
        selections: selLines,
      },
    ]);
    setConfiguringPack(null);
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const q = search.trim().toLowerCase();
    if (!q) return;

    const exactSku = skus.find((s) => s.active && s.skuCode.toLowerCase() === q);
    if (exactSku) {
      addSkuToCart(exactSku);
      setSearch('');
      return;
    }

    const exactPack = packs.find((p) => p.active && p.packCode.toLowerCase() === q);
    if (exactPack) {
      addPackAutoToCart(exactPack);
      setSearch('');
      return;
    }

    if (filteredSKUs.length === 1 && filteredPacks.length === 0) {
      addSkuToCart(filteredSKUs[0]);
      setSearch('');
    } else if (filteredPacks.length === 1 && filteredSKUs.length === 0) {
      addPackAutoToCart(filteredPacks[0]);
      setSearch('');
    }
  };

  const updateCartQuantity = (lineId: string, nextQty: number) => {
    setPosError(null);
    if (nextQty <= 0) {
      setCart((prev) => prev.filter((it) => it.id !== lineId));
      return;
    }
    const target = cart.find((it) => it.id === lineId);
    if (!target) return;

    const delta = nextQty - target.quantity;
    if (delta > 0) {
      if (target.itemType === 'sku' && target.skuId) {
        const rem = remainingBySkuId.get(target.skuId) ?? 0;
        if (rem < delta) {
          setPosError(`Solo quedan ${rem + target.quantity} unidades disponibles de este SKU.`);
          return;
        }
      } else if (target.itemType === 'pack' && target.packId && target.autoFill) {
        const remPacks = remainingPacksByPackId.get(target.packId) ?? 0;
        if (remPacks < delta) {
          setPosError(`Stock insuficiente para agregar más unidades de este pack.`);
          return;
        }
      } else if (target.itemType === 'pack' && !target.autoFill) {
        setPosError('Los packs armados con sabores específicos se ajustan agregando otro pack.');
        return;
      }
    }

    setCart((prev) =>
      prev.map((it) => (it.id === lineId ? { ...it, quantity: nextQty } : it))
    );
  };

  const updateCartUnitPrice = (lineId: string, nextPrice: number) => {
    if (!isAdmin) return;
    setPosError(null);
    const cleanPrice = Math.max(0, Math.min(10_000_000, Math.round(Number(nextPrice) || 0)));
    setCart((prev) =>
      prev.map((it) => (it.id === lineId ? { ...it, unitPriceCLP: cleanPrice } : it))
    );
  };

  const removeCartLine = (lineId: string) => {
    setCart((prev) => prev.filter((it) => it.id !== lineId));
    setPriceDrafts((prev) => {
      if (!(lineId in prev)) return prev;
      const next = { ...prev };
      delete next[lineId];
      return next;
    });
  };

  const clearCart = () => {
    setCart([]);
    setPriceDrafts({});
    setDiscountInput('');
    setCashReceivedInput('');
    setNotes('');
    setShowNoteInput(false);
    setCustomerName('');
    setPosError(null);
  };

  const handleCheckout = async () => {
    if (cart.length === 0) return;
    setPosError(null);

    if (paymentMethod === 'efectivo' && cashReceivedCLP < totalCLP) {
      setPosError('El monto recibido en efectivo no puede ser menor al total a pagar.');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        documentType,
        paymentMethod,
        customerName: customerName.trim() || 'Cliente Presencial',
        discountCLP,
        amountPaidCLP: paymentMethod === 'efectivo' ? cashReceivedCLP : totalCLP,
        notes: notes.trim(),
        items: cart.map((line) =>
          line.itemType === 'sku'
            ? {
                itemType: 'sku' as const,
                skuId: line.skuId,
                quantity: line.quantity,
                ...(isAdmin ? { unitPriceCLP: line.unitPriceCLP } : {}),
              }
            : {
                itemType: 'pack' as const,
                packId: line.packId,
                quantity: line.quantity,
                autoFill: Boolean(line.autoFill),
                ...(isAdmin ? { unitPriceCLP: line.unitPriceCLP } : {}),
                selections: line.autoFill
                  ? undefined
                  : line.selections?.map((s) => ({
                      ruleId: s.ruleId,
                      skuId: s.skuId,
                      quantity: s.quantity,
                    })),
              }
        ),
      };

      const res = await apiRequest<{ sale: POSSale }>('/api/pos/sales', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      clearCart();
      setMobilePane('catalog');
      setReceiptSale(res.sale);
      setCopiedReceipt(false);
      await onRefresh();
    } catch (err) {
      setPosError(err instanceof Error ? err.message : 'No se pudo completar la venta.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVoidSale = async (saleId: string) => {
    setHistoryError(null);
    setVoidingId(saleId);
    try {
      await apiRequest(`/api/pos/sales/${saleId}/void`, { method: 'POST' });
      setVoidConfirmId(null);
      await onRefresh();
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : 'No se pudo anular la venta.');
    } finally {
      setVoidingId(null);
    }
  };

  const buildTicketText = (sale: POSSale): string => {
    const lines = [
      'LA BODEGUITA DE LA MELIVILU',
      `${DOC_LABELS[sale.documentType]} · ${sale.saleNumber}`,
      `Fecha: ${formatDateTime(sale.createdAt)}`,
      `Cliente: ${sale.customerName}`,
      `Pago: ${PAYMENT_LABELS[sale.paymentMethod]}`,
      '--------------------------------',
      ...sale.items.map(
        (it) =>
          `${it.quantity}x ${it.itemName} -> ${formatCLP(it.unitPriceCLP * it.quantity)}`
      ),
      '--------------------------------',
      `Subtotal: ${formatCLP(sale.subtotalCLP)}`,
      ...(sale.discountCLP > 0 ? [`Descuento: -${formatCLP(sale.discountCLP)}`] : []),
      `TOTAL: ${formatCLP(sale.totalCLP)}`,
      ...(sale.paymentMethod === 'efectivo'
        ? [
            `Recibido: ${formatCLP(sale.amountPaidCLP)}`,
            `Vuelto: ${formatCLP(sale.changeCLP)}`,
          ]
        : []),
    ];
    return lines.join('\n');
  };

  const handleCopyTicket = async (sale: POSSale) => {
    try {
      await navigator.clipboard.writeText(buildTicketText(sale));
      setCopiedReceipt(true);
      window.setTimeout(() => setCopiedReceipt(false), 2000);
    } catch {
      // Clipboard blocked in some contexts; ignore gracefully
    }
  };

  const totalUnitsInCart = cart.reduce((acc, it) => acc + it.quantity, 0);
  const latestCartItem = cart.length > 0 ? cart[cart.length - 1] : null;

  const cashShort = paymentMethod === 'efectivo' && cashReceivedCLP < totalCLP;

  return (
    <div className="space-y-2 sm:flex sm:min-h-0 sm:flex-1 sm:flex-col sm:gap-2 sm:space-y-0 sm:overflow-hidden">
      {/* Barra superior unificada POS: módulos, pestañas, caja del día y actualizar en una sola línea */}
      <div className="relative shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 sm:px-3 sm:py-1.5">
        {/* Vista celular (< sm): cabecera compacta + selector 3 vías */}
        <div className="flex flex-col gap-1.5 sm:hidden">
          <div className="flex items-center justify-between gap-2">
            {onOpenModules ? (
              <button
                type="button"
                onClick={onOpenModules}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                aria-label="Abrir módulos"
              >
                <Menu className="h-4 w-4 text-slate-600" />
                <span>Módulos</span>
              </button>
            ) : (
              <span className="font-display text-sm font-bold text-slate-900">Venta (POS)</span>
            )}

            <div className="flex items-center gap-1.5 text-xs">
              <div className="text-right tabular-nums">
                <span className="text-slate-500">Hoy </span>
                <strong className="font-mono font-bold text-emerald-700">
                  {formatCLP(todayStats.total)}
                </strong>
              </div>
              <button
                type="button"
                onClick={() => void onRefresh()}
                disabled={loadingData}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 shrink-0"
                aria-label="Actualizar datos"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingData ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => {
                setPosTab('terminal');
                setMobilePane('catalog');
              }}
              className={`inline-flex min-h-[38px] items-center justify-center gap-1 rounded-md px-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                posTab === 'terminal' && mobilePane === 'catalog'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600'
              }`}
            >
              <Package className="h-3.5 w-3.5 shrink-0" />
              <span>Productos</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPosTab('terminal');
                setMobilePane('ticket');
              }}
              className={`inline-flex min-h-[38px] items-center justify-center gap-1 rounded-md px-1.5 text-xs font-semibold transition-colors whitespace-nowrap tabular-nums ${
                posTab === 'terminal' && mobilePane === 'ticket'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : cart.length > 0
                    ? 'bg-emerald-50 text-emerald-800'
                    : 'text-slate-600'
              }`}
            >
              <ShoppingCart className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                {cart.length > 0 ? `Ticket (${totalUnitsInCart})` : 'Ticket'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setPosTab('history')}
              className={`inline-flex min-h-[38px] items-center justify-center gap-1 rounded-md px-1.5 text-xs font-semibold transition-colors whitespace-nowrap tabular-nums ${
                posTab === 'history' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              <History className="h-3.5 w-3.5 shrink-0" />
              <span>Ventas ({posSales.length})</span>
            </button>
          </div>
        </div>

        {/* Vista tablet y desktop (sm+): 1 sola barra superior de 40px */}
        <div className="hidden sm:flex items-center justify-between gap-2 min-h-[38px]">
          <div className="flex items-center gap-2 min-w-0">
            {onOpenModules && (
              <button
                type="button"
                onClick={onOpenModules}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                aria-label="Abrir módulos"
              >
                <Menu className="h-4 w-4 text-slate-600" />
                <span>Módulos</span>
              </button>
            )}

            <div className="inline-flex rounded-lg bg-slate-100 p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setPosTab('terminal')}
                className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                  posTab === 'terminal' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ShoppingCart className="h-3.5 w-3.5" />
                <span>Caja</span>
              </button>
              <button
                type="button"
                onClick={() => setPosTab('history')}
                className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors whitespace-nowrap tabular-nums ${
                  posTab === 'history' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <History className="h-3.5 w-3.5" />
                <span>Ventas ({posSales.length})</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="flex items-baseline gap-1.5 text-xs whitespace-nowrap tabular-nums">
              <span className="hidden md:inline text-slate-500">Caja hoy:</span>
              <strong className="font-mono text-sm font-bold text-emerald-700">
                {formatCLP(todayStats.total)}
              </strong>
              <span className="font-mono text-[11px] text-slate-500">
                · {todayStats.count} {todayStats.count === 1 ? 'vta' : 'vtas'}
              </span>
            </div>

            <button
              type="button"
              onClick={() => void onRefresh()}
              disabled={loadingData}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              aria-label="Actualizar datos"
              title="Actualizar inventario y ventas"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingData ? 'animate-spin' : ''}`} />
              <span className="hidden lg:inline">{loadingData ? 'Cargando...' : 'Actualizar'}</span>
            </button>
          </div>
        </div>

        {loadingData && (
          <div
            role="progressbar"
            aria-label="Sincronizando datos"
            className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-emerald-100"
          >
            <div className="h-full w-1/2 animate-pulse rounded-full bg-emerald-600" />
          </div>
        )}
      </div>

      {posTab === 'terminal' ? (
        <div className="grid grid-cols-1 gap-2 sm:min-h-0 sm:flex-1 sm:grid-cols-[minmax(0,1fr)_310px] sm:grid-rows-[minmax(0,1fr)] sm:overflow-hidden md:grid-cols-[minmax(0,1.25fr)_340px] lg:grid-cols-[minmax(0,1.45fr)_370px] xl:grid-cols-[minmax(0,1.65fr)_400px]">
          {/* Columna Izquierda: Buscador fijo arriba + Grilla Rápida con scroll propio */}
          <section
            className={`rounded-xl border border-slate-200 bg-white p-2.5 sm:p-3 sm:flex sm:h-full sm:min-h-0 sm:flex-col sm:overflow-hidden ${
              mobilePane === 'catalog' ? 'block' : 'hidden sm:flex'
            }`}
          >
            <div className="shrink-0 flex flex-col gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  ref={searchInputRef}
                  type="text"
                  inputMode="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={handleSearchKeyDown}
                  placeholder="Buscar o escanear SKU, producto, sabor o pack..."
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      searchInputRef.current?.focus();
                    }}
                    aria-label="Limpiar búsqueda"
                    className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto">
                <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 shrink-0">
                  {(
                    [
                      ['all', 'Todo'],
                      ['skus', `SKUs (${skus.length})`],
                      ['packs', `Packs (${activePacksCount})`],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setCatalogType(key)}
                      className={`h-8 rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                        catalogType === key
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {catalogType !== 'packs' && (
                  <div className="flex items-center gap-1 overflow-x-auto rounded-lg bg-slate-100 p-0.5 min-w-0 flex-1">
                    {brands.map((b) => (
                      <button
                        key={b}
                        type="button"
                        onClick={() => setBrandFilter(b)}
                        className={`h-8 rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          brandFilter === b
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {b}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="mt-2 sm:min-h-0 sm:flex-1 sm:overflow-y-auto sm:pr-1">
              {/* Packs */}
              {filteredPacks.length > 0 && (
                <div>
                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Packs Armables ({filteredPacks.length})
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
                    {filteredPacks.map((pack) => {
                      const remPacks = remainingPacksByPackId.get(pack.id) ?? 0;
                      const disabled = remPacks <= 0;
                      return (
                        <div
                          key={pack.id}
                          className={`flex h-full flex-col justify-between rounded-lg border p-2.5 transition-colors ${
                            disabled
                              ? 'border-slate-200 bg-slate-50 opacity-60'
                              : 'border-slate-200 bg-white hover:border-emerald-500'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="truncate text-sm font-semibold text-slate-900">
                                {pack.name}
                              </div>
                              <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                                {pack.packCode} · {remPacks} disp.
                              </div>
                            </div>
                            <div className="font-mono text-sm font-bold text-slate-900 tabular-nums shrink-0">
                              {formatCLP(pack.salePriceCLP)}
                            </div>
                          </div>

                          <div className="mt-2 flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={disabled}
                              onClick={() => addPackAutoToCart(pack)}
                              className="inline-flex h-9 flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-xs font-semibold text-white transition-transform active:scale-[0.98] hover:bg-emerald-700 disabled:bg-slate-300"
                            >
                              <Plus className="h-3.5 w-3.5" />
                              <span>Agregar FEFO</span>
                            </button>
                            <button
                              type="button"
                              disabled={disabled}
                              onClick={() => openPackConfigModal(pack)}
                              className="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition-transform active:scale-[0.98] hover:bg-slate-50 disabled:opacity-50"
                              title="Elegir sabores manualmente"
                            >
                              <SlidersHorizontal className="h-3.5 w-3.5" />
                              <span>Sabores</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* SKUs */}
              {catalogType !== 'packs' && (
                <div className={filteredPacks.length > 0 ? 'mt-3' : ''}>
                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Productos Individuales ({filteredSKUs.length})
                  </div>

                  {filteredSKUs.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-slate-200 py-8 text-center text-sm text-slate-500">
                      <p>No hay productos que coincidan con la búsqueda.</p>
                      {(search || brandFilter !== 'Todas') && (
                        <button
                          type="button"
                          onClick={() => {
                            setSearch('');
                            setBrandFilter('Todas');
                            searchInputRef.current?.focus();
                          }}
                          className="mt-3 inline-flex min-h-[38px] items-center rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          Limpiar filtros
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="grid auto-rows-fr grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-4">
                      {filteredSKUs.map((sku) => {
                        const rem = remainingBySkuId.get(sku.id) ?? 0;
                        const inCartQty = skuQtyInCart.get(sku.id) ?? 0;
                        const disabled = rem <= 0;

                        return (
                          <button
                            key={sku.id}
                            type="button"
                            disabled={disabled}
                            onClick={() => addSkuToCart(sku)}
                            className={`group flex h-full min-h-[88px] sm:min-h-[94px] flex-col justify-between rounded-lg border p-2.5 text-left transition-all duration-100 active:scale-[0.98] ${
                              disabled
                                ? 'cursor-not-allowed border-slate-200 bg-slate-50 opacity-60'
                                : inCartQty > 0
                                  ? 'border-emerald-600 bg-emerald-50/50 ring-1 ring-emerald-500/25 hover:bg-emerald-50'
                                  : 'border-slate-200 bg-white hover:border-emerald-500 hover:bg-slate-50/60'
                            }`}
                          >
                            <div className="w-full">
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="truncate text-[11px] font-semibold text-emerald-800">
                                  {sku.brand}
                                </span>
                                {inCartQty > 0 ? (
                                  <span className="font-mono text-xs font-bold text-emerald-700 tabular-nums shrink-0">
                                    {inCartQty}x
                                  </span>
                                ) : (
                                  <span className="hidden sm:inline font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                                    {sku.weightGrams}g
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 line-clamp-2 text-xs sm:text-sm font-semibold leading-snug text-slate-900">
                                {sku.name} · {sku.flavor}
                              </div>
                            </div>

                            <div className="mt-2 flex w-full items-baseline justify-between gap-1.5 border-t border-slate-100 pt-1.5">
                              <span
                                className={`font-mono text-[11px] font-semibold tabular-nums ${
                                  rem === 0
                                    ? 'text-red-700'
                                    : rem <= 5
                                      ? 'text-amber-700'
                                      : 'text-slate-500'
                                }`}
                              >
                                {rem === 0 ? 'Sin stock' : `${rem} disp.`}
                              </span>
                              <span className="font-mono text-xs sm:text-sm font-bold text-slate-900 tabular-nums shrink-0">
                                {formatCLP(sku.salePriceCLP)}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* Columna Derecha: Ticket con cabecera y botón Cobrar siempre fijos; solo los ítems hacen scroll */}
          <section
            className={`rounded-xl border border-slate-200 bg-white sm:flex sm:h-full sm:min-h-0 sm:flex-col sm:overflow-hidden ${
              mobilePane === 'ticket' ? 'block' : 'hidden sm:flex'
            }`}
          >
            <div className="shrink-0 space-y-1.5 border-b border-slate-100 px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Receipt className="h-4 w-4 text-emerald-600 shrink-0" />
                  <h3 className="text-sm font-semibold text-slate-900 whitespace-nowrap">Ticket</h3>
                  <span className="font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                    ({totalUnitsInCart})
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <select
                    aria-label="Tipo de documento"
                    value={documentType}
                    onChange={(e) => setDocumentType(e.target.value as POSDocumentType)}
                    className="h-7 rounded-md border border-slate-200 bg-slate-50 px-2 text-xs font-medium text-slate-700"
                  >
                    <option value="boleta">Boleta</option>
                    <option value="comprobante_interno">Comprobante</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => setMobilePane('catalog')}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 sm:hidden"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Agregar</span>
                  </button>
                  {cart.length > 0 && (
                    <button
                      type="button"
                      onClick={clearCart}
                      className="h-7 rounded-md px-2 text-xs font-medium text-slate-500 hover:bg-red-50 hover:text-red-700"
                    >
                      Limpiar
                    </button>
                  )}
                </div>
              </div>

              {/* Cliente, Descuento rápido y Nota en una sola fila */}
              <div className="grid grid-cols-[minmax(0,1fr)_78px_auto] items-center gap-1.5">
                <input
                  type="text"
                  aria-label="Nombre del cliente"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Cliente Presencial (opcional)"
                  className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
                />
                <div className="relative">
                  <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[11px] text-slate-400">
                    -$
                  </span>
                  <input
                    id="pos-discount"
                    aria-label="Descuento en pesos"
                    type="number"
                    min={0}
                    max={subtotalCLP}
                    placeholder="Desc."
                    value={discountInput}
                    onChange={(e) => setDiscountInput(e.target.value)}
                    className="h-8 w-full rounded-lg border border-slate-200 pl-6 pr-1.5 text-right font-mono text-xs font-semibold text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 tabular-nums focus:border-emerald-600 focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setShowNoteInput((v) => !v)}
                  className={`h-8 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    showNoteInput || notes.trim().length > 0
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {notes.trim().length > 0 ? 'Nota*' : '+ Nota'}
                </button>
              </div>

              {(showNoteInput || notes.trim().length > 0) && (
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Nota interna opcional (ej. referencia transferencia)..."
                  className="h-8 w-full rounded-lg border border-slate-200 px-2.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
                />
              )}
            </div>

            {/* Líneas del carro: scroll interno en tablet/desktop; flujo natural en celular */}
            <div
              ref={cartListRef}
              className="flex-1 px-3 py-1 sm:min-h-0 sm:overflow-y-auto"
            >
              {cart.length === 0 ? (
                <div className="flex h-full min-h-[64px] flex-col items-center justify-center py-4 text-center">
                  <Package className="h-5 w-5 text-slate-300" />
                  <p className="mt-1 text-xs font-medium text-slate-500">
                    Toca un producto o escanea un código para armar la venta.
                  </p>
                  <button
                    type="button"
                    onClick={() => setMobilePane('catalog')}
                    className="mt-3 inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 sm:hidden"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Elegir productos</span>
                  </button>
                </div>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {cart.map((line) => {
                    const priceModified = line.unitPriceCLP !== line.catalogPriceCLP;
                    const draftVal = priceDrafts[line.id];
                    return (
                      <li key={line.id} className="py-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-semibold text-slate-900">
                              {line.itemName}
                            </div>
                            <div className="truncate text-[11px] text-slate-500">
                              {line.subtitle}
                            </div>
                            {line.selections && line.selections.length > 0 && (
                              <div className="mt-0.5 space-y-0.5 text-[11px] text-slate-500">
                                {line.selections.map((s) => (
                                  <div key={`${line.id}-${s.skuId}-${s.ruleId || ''}`}>
                                    {s.quantity}x {s.brand} {s.flavor}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                              {formatCLP(line.unitPriceCLP * line.quantity)}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeCartLine(line.id)}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600"
                              aria-label={`Quitar ${line.itemName}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="mt-1.5 flex items-center justify-between gap-2">
                          <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50">
                            <button
                              type="button"
                              onClick={() => updateCartQuantity(line.id, line.quantity - 1)}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-l-lg text-slate-700 hover:bg-white active:bg-slate-100"
                              aria-label="Disminuir cantidad"
                            >
                              <Minus className="h-3.5 w-3.5" />
                            </button>
                            <span className="w-7 text-center font-mono text-xs font-semibold text-slate-900 tabular-nums">
                              {line.quantity}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateCartQuantity(line.id, line.quantity + 1)}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-r-lg text-slate-700 hover:bg-white active:bg-slate-100"
                              aria-label="Aumentar cantidad"
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          {isAdmin ? (
                            <div className="flex items-center gap-1">
                              <label
                                htmlFor={`price-${line.id}`}
                                className="text-[11px] text-slate-500"
                              >
                                $
                              </label>
                              <input
                                id={`price-${line.id}`}
                                type="number"
                                min={0}
                                step={10}
                                value={draftVal !== undefined ? draftVal : String(line.unitPriceCLP)}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  setPriceDrafts((prev) => ({ ...prev, [line.id]: raw }));
                                  if (raw.trim() !== '') {
                                    updateCartUnitPrice(line.id, parseInt(raw, 10) || 0);
                                  }
                                }}
                                onBlur={() => {
                                  const raw = priceDrafts[line.id];
                                  if (raw !== undefined) {
                                    updateCartUnitPrice(line.id, parseInt(raw, 10) || 0);
                                    setPriceDrafts((prev) => {
                                      const next = { ...prev };
                                      delete next[line.id];
                                      return next;
                                    });
                                  }
                                }}
                                aria-label={`Precio unitario de ${line.itemName}`}
                                className={`h-8 w-20 rounded-lg border px-2 text-right font-mono text-xs font-semibold tabular-nums ${
                                  priceModified
                                    ? 'border-amber-500 bg-amber-50 text-amber-900'
                                    : 'border-slate-300 bg-white text-slate-900'
                                }`}
                              />
                              {priceModified && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPriceDrafts((prev) => {
                                      const next = { ...prev };
                                      delete next[line.id];
                                      return next;
                                    });
                                    updateCartUnitPrice(line.id, line.catalogPriceCLP);
                                  }}
                                  className="h-8 rounded-md px-1.5 text-[11px] font-medium text-amber-700 hover:bg-amber-50"
                                  title={`Restaurar precio lista (${formatCLP(line.catalogPriceCLP)})`}
                                >
                                  Lista
                                </button>
                              )}
                            </div>
                          ) : (
                            <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                              {formatCLP(line.unitPriceCLP)} c/u
                            </span>
                          )}
                        </div>

                        {isAdmin && priceModified && (
                          <div className="mt-0.5 text-[11px] text-amber-700 tabular-nums">
                            Lista: {formatCLP(line.catalogPriceCLP)}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Zona de pago anclada abajo: altura estable para que Cobrar jamás baje al agregar productos */}
            <div className="shrink-0 space-y-1.5 border-t border-slate-200 bg-slate-50/90 px-3 py-2">
              {discountCLP > 0 && (
                <div className="flex items-center justify-between text-[11px] text-slate-600 tabular-nums">
                  <span>Subtotal {formatCLP(subtotalCLP)}</span>
                  <span className="font-mono font-semibold text-amber-700">
                    Descuento -{formatCLP(discountCLP)}
                  </span>
                </div>
              )}

              {/* Medio de pago en 1 fila táctil */}
              <div className="grid grid-cols-4 gap-1">
                {PAYMENT_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = paymentMethod === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setPaymentMethod(opt.id)}
                      className={`inline-flex h-8 sm:h-9 items-center justify-center gap-1 rounded-lg border px-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                        active
                          ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>

              {paymentMethod === 'efectivo' && (
                <div className="rounded-lg border border-slate-200 bg-white p-1.5 space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5">
                      <label htmlFor="pos-cash" className="font-medium text-slate-700 whitespace-nowrap">
                        Recibido $
                      </label>
                      <input
                        id="pos-cash"
                        type="number"
                        min={0}
                        disabled={totalCLP === 0}
                        placeholder={totalCLP > 0 ? String(totalCLP) : '0'}
                        value={cashReceivedInput}
                        onChange={(e) => setCashReceivedInput(e.target.value)}
                        className="h-7 w-20 sm:w-24 rounded-md border border-slate-300 bg-slate-50 px-2 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums disabled:opacity-50"
                      />
                    </div>
                    <div className="text-right tabular-nums whitespace-nowrap">
                      <span className="text-slate-500">Vuelto: </span>
                      <span
                        className={`font-mono text-xs font-bold ${
                          totalCLP === 0
                            ? 'text-slate-400'
                            : changeCLP < 0
                              ? 'text-red-700'
                              : 'text-emerald-700'
                        }`}
                      >
                        {totalCLP === 0
                          ? '$0'
                          : changeCLP < 0
                            ? `Faltan ${formatCLP(Math.abs(changeCLP))}`
                            : formatCLP(changeCLP)}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-5 gap-1">
                    <button
                      type="button"
                      disabled={totalCLP === 0}
                      onClick={() => setCashReceivedInput(String(totalCLP))}
                      className="h-7 rounded-md border border-slate-200 bg-slate-50 px-1 text-[10px] sm:text-[11px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap"
                    >
                      Exacto
                    </button>
                    {[2000, 5000, 10000, 20000].map((bill) => (
                      <button
                        key={bill}
                        type="button"
                        disabled={totalCLP === 0}
                        onClick={() => setCashReceivedInput(String(bill))}
                        className="h-7 rounded-md border border-slate-200 bg-slate-50 px-1 font-mono text-[10px] sm:text-[11px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 tabular-nums whitespace-nowrap"
                      >
                        {formatCLP(bill)}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {posError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-700"
                >
                  {posError}
                </div>
              )}

              <button
                type="button"
                disabled={submitting || cart.length === 0 || cashShort}
                onClick={() => void handleCheckout()}
                className="hidden sm:flex min-h-[46px] w-full items-center justify-between gap-2 rounded-xl bg-emerald-600 px-3.5 text-sm font-semibold text-white transition-all active:scale-[0.99] hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
              >
                <span className="flex items-center gap-1.5 min-w-0 truncate">
                  <Check className="h-4 w-4 shrink-0" />
                  <span className="truncate">
                    {submitting
                      ? 'Procesando venta...'
                      : cart.length === 0
                        ? 'Agrega productos'
                        : cashShort
                          ? `Faltan ${formatCLP(Math.abs(changeCLP))}`
                          : `Cobrar · ${
                              PAYMENT_OPTIONS.find((p) => p.id === paymentMethod)?.label || ''
                            }`}
                  </span>
                </span>
                <span className="font-mono text-base sm:text-lg font-bold tabular-nums shrink-0">
                  {formatCLP(totalCLP)}
                </span>
              </button>
            </div>
          </section>
        </div>
      ) : (
        /* Historial de Ventas POS */
        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 sm:min-h-0 sm:flex-1 sm:overflow-y-auto">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1 sm:max-w-sm">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                inputMode="search"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Buscar por folio, cliente, pago o producto..."
                className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-white pl-10 pr-9 text-sm focus:border-emerald-600 focus:outline-none"
              />
              {historySearch && (
                <button
                  type="button"
                  onClick={() => setHistorySearch('')}
                  aria-label="Limpiar búsqueda de ventas"
                  className="absolute right-2 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            <div className="text-xs text-slate-500">
              Cada venta POS descuenta inventario físico al instante y registra su movimiento en Kardex.
            </div>
          </div>

          {historyError && (
            <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {historyError}
            </div>
          )}

          {filteredHistory.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500">
              {posSales.length === 0
                ? 'Aún no registras ventas en el Punto de Venta.'
                : 'No hay ventas POS que coincidan con la búsqueda.'}
            </div>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[820px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 font-semibold text-slate-500">
                    <th className="py-2.5 pr-3">Folio</th>
                    <th className="px-3 py-2.5">Fecha / Hora</th>
                    <th className="px-3 py-2.5">Cliente / Doc.</th>
                    <th className="px-3 py-2.5">Detalle</th>
                    <th className="px-3 py-2.5">Pago</th>
                    <th className="px-3 py-2.5 text-right">Total</th>
                    <th className="px-3 py-2.5">Estado</th>
                    <th className="py-2.5 pl-3 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredHistory.map((sale) => (
                    <tr key={sale.id} className="hover:bg-slate-50/70">
                      <td className="py-3 pr-3 font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {sale.saleNumber}
                      </td>
                      <td className="px-3 py-3 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                        {formatDateTime(sale.createdAt)}
                      </td>
                      <td className="px-3 py-3">
                        <div className="font-medium text-slate-900">{sale.customerName}</div>
                        <div className="text-[11px] text-slate-500">
                          {sale.documentType === 'boleta' ? 'Boleta' : 'Comprobante interno'}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-slate-700">
                        {sale.items.map((it) => `${it.quantity}x ${it.itemName}`).join(' · ')}
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap text-slate-700">
                        {PAYMENT_OPTIONS.find((p) => p.id === sale.paymentMethod)?.label ||
                          sale.paymentMethod}
                      </td>
                      <td className="px-3 py-3 text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatCLP(sale.totalCLP)}
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap font-semibold">
                        <span
                          className={
                            sale.status === 'completada' ? 'text-emerald-700' : 'text-red-700'
                          }
                        >
                          {sale.status === 'completada' ? 'Completada' : 'Anulada'}
                        </span>
                      </td>
                      <td className="py-3 pl-3 text-right whitespace-nowrap">
                        {voidConfirmId === sale.id ? (
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={voidingId === sale.id}
                              onClick={() => void handleVoidSale(sale.id)}
                              className="min-h-[36px] rounded-lg bg-red-600 px-3 text-xs font-semibold text-white hover:bg-red-700"
                            >
                              {voidingId === sale.id ? '...' : 'Confirmar anulación'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setVoidConfirmId(null)}
                              className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-600"
                            >
                              No
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setReceiptSale(sale);
                                setCopiedReceipt(false);
                              }}
                              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              <Receipt className="h-3.5 w-3.5" />
                              <span>Ticket</span>
                            </button>
                            {sale.status === 'completada' && (
                              <button
                                type="button"
                                onClick={() => {
                                  setHistoryError(null);
                                  setVoidConfirmId(sale.id);
                                }}
                                className="inline-flex min-h-[36px] items-center rounded-lg border border-red-200 bg-white px-2.5 text-xs font-semibold text-red-700 hover:bg-red-50"
                              >
                                Anular
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Modal: Configurar sabores de Pack en POS */}
      {configuringPack && (
        <div
          onClick={() => setConfiguringPack(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 sm:p-6"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Armar {configuringPack.name}
                </h3>
                <p className="mt-0.5 font-mono text-xs text-slate-500">
                  {configuringPack.packCode} · {formatCLP(configuringPack.salePriceCLP)} c/u
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfiguringPack(null)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
              <span className="font-medium text-slate-700">Cantidad de packs</span>
              <div className="inline-flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPackQty((q) => Math.max(1, q - 1))}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-300 bg-white font-semibold"
                >
                  -
                </button>
                <span className="w-8 text-center font-mono text-sm font-bold tabular-nums">
                  {packQty}
                </span>
                <button
                  type="button"
                  onClick={() => setPackQty((q) => q + 1)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-300 bg-white font-semibold"
                >
                  +
                </button>
              </div>
            </div>

            <div className="mt-4 space-y-4">
              {configuringPack.resolvedRules.map((rule) => {
                const expected = rule.requiredQty * packQty;
                const ruleMap = packSelections[rule.id] || {};
                const currentSum =
                  rule.ruleType === 'sku'
                    ? expected
                    : Object.values(ruleMap).reduce((a, b) => a + (b || 0), 0);

                return (
                  <div key={rule.id} className="rounded-lg border border-slate-200 p-3.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-900">
                        {rule.label || rule.matchValue}
                      </span>
                      <span
                        className={`font-mono font-bold tabular-nums ${
                          currentSum === expected ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {currentSum} / {expected} u.
                      </span>
                    </div>

                    {rule.ruleType === 'sku' ? (
                      <p className="mt-2 text-xs text-slate-600">
                        Producto fijo: {expected} u. de {rule.matchValue}
                      </p>
                    ) : (
                      <div className="mt-2.5 space-y-2">
                        {rule.matchingSkus.map((cand) => {
                          const remAvail = remainingBySkuId.get(cand.skuId) ?? 0;
                          const val = ruleMap[cand.skuId] || 0;
                          return (
                            <div
                              key={cand.skuId}
                              className="flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-medium text-slate-800">
                                  {cand.brand} · {cand.flavor} ({cand.weightGrams}g)
                                </div>
                                <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                                  {remAvail} disp. · Vence {formatShortDate(cand.expiresAt)}
                                </div>
                              </div>
                              <div className="inline-flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPackSelections((prev) => ({
                                      ...prev,
                                      [rule.id]: {
                                        ...(prev[rule.id] || {}),
                                        [cand.skuId]: Math.max(0, val - 1),
                                      },
                                    }))
                                  }
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white"
                                >
                                  -
                                </button>
                                <input
                                  type="number"
                                  min={0}
                                  max={remAvail}
                                  value={val}
                                  onChange={(e) => {
                                    const next = Math.max(
                                      0,
                                      Math.min(remAvail, parseInt(e.target.value, 10) || 0)
                                    );
                                    setPackSelections((prev) => ({
                                      ...prev,
                                      [rule.id]: {
                                        ...(prev[rule.id] || {}),
                                        [cand.skuId]: next,
                                      },
                                    }));
                                  }}
                                  className="h-8 w-14 rounded-md border border-slate-300 text-center font-mono text-xs font-semibold tabular-nums"
                                />
                                <button
                                  type="button"
                                  disabled={val >= remAvail || currentSum >= expected}
                                  onClick={() =>
                                    setPackSelections((prev) => ({
                                      ...prev,
                                      [rule.id]: {
                                        ...(prev[rule.id] || {}),
                                        [cand.skuId]: Math.min(remAvail, val + 1),
                                      },
                                    }))
                                  }
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white disabled:opacity-40"
                                >
                                  +
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {packModalError && (
              <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {packModalError}
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfiguringPack(null)}
                className="min-h-[44px] rounded-lg border border-slate-200 px-4 text-xs font-semibold text-slate-700"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmConfiguredPack}
                className="min-h-[44px] rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                Agregar al ticket
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Comprobante / Ticket POS tipo Bsale */}
      {receiptSale && (
        <div
          onClick={() => setReceiptSale(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl border border-slate-200 bg-white p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-emerald-700">
                  {receiptSale.status === 'anulada' ? 'Venta Anulada' : 'Venta Registrada'}
                </div>
                <h3 className="mt-0.5 font-mono text-lg font-bold text-slate-900 tabular-nums">
                  {receiptSale.saleNumber}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setReceiptSale(null)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-xs text-slate-800">
              <div className="text-center font-sans text-sm font-bold text-slate-900">
                La Bodeguita de la Melivilu
              </div>
              <div className="mt-0.5 text-center text-[11px] text-slate-500">
                {DOC_LABELS[receiptSale.documentType]}
              </div>

              <div className="mt-3 space-y-1 border-y border-dashed border-slate-300 py-2.5 text-[11px]">
                <div className="flex justify-between">
                  <span className="text-slate-500">Folio</span>
                  <span className="font-semibold">{receiptSale.saleNumber}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Fecha</span>
                  <span>{formatDateTime(receiptSale.createdAt)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Cliente</span>
                  <span>{receiptSale.customerName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Pago</span>
                  <span>{PAYMENT_LABELS[receiptSale.paymentMethod]}</span>
                </div>
              </div>

              <div className="mt-2.5 space-y-2 border-b border-dashed border-slate-300 pb-2.5">
                {receiptSale.items.map((it) => (
                  <div key={it.id} className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-sans font-medium text-slate-900">
                        {it.quantity}x {it.itemName}
                      </div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        {formatCLP(it.unitPriceCLP)} c/u
                      </div>
                    </div>
                    <div className="font-semibold text-slate-900 tabular-nums shrink-0">
                      {formatCLP(it.unitPriceCLP * it.quantity)}
                    </div>
                  </div>
                ))}
              </div>

              <div className="mt-2.5 space-y-1 tabular-nums">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal</span>
                  <span>{formatCLP(receiptSale.subtotalCLP)}</span>
                </div>
                {receiptSale.discountCLP > 0 && (
                  <div className="flex justify-between text-amber-700">
                    <span>Descuento</span>
                    <span>-{formatCLP(receiptSale.discountCLP)}</span>
                  </div>
                )}
                <div className="flex justify-between pt-1 text-sm font-bold text-slate-900">
                  <span>TOTAL</span>
                  <span>{formatCLP(receiptSale.totalCLP)}</span>
                </div>
                {receiptSale.paymentMethod === 'efectivo' && (
                  <>
                    <div className="flex justify-between text-[11px] text-slate-600">
                      <span>Recibido</span>
                      <span>{formatCLP(receiptSale.amountPaidCLP)}</span>
                    </div>
                    <div className="flex justify-between text-[11px] font-semibold text-emerald-700">
                      <span>Vuelto</span>
                      <span>{formatCLP(receiptSale.changeCLP)}</span>
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyTicket(receiptSale)}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                {copiedReceipt ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
                <span>{copiedReceipt ? 'Copiado' : 'Copiar'}</span>
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Printer className="h-4 w-4" />
                <span>Imprimir</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setReceiptSale(null);
                  setTimeout(() => searchInputRef.current?.focus(), 50);
                }}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                Nueva venta
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Barra inferior fija de Cobro en celular (< sm): siempre accesible sin bajar toda la pantalla */}
      {posTab === 'terminal' && cart.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 px-3 py-1.5 backdrop-blur-xs sm:hidden">
          {mobilePane === 'catalog' ? (
            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setMobilePane('ticket')}
                className="min-w-0 flex-1 text-left"
              >
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 tabular-nums">
                  <span>
                    {totalUnitsInCart} {totalUnitsInCart === 1 ? 'ítem' : 'ítems'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-emerald-700">{formatCLP(totalCLP)}</span>
                </div>
                {latestCartItem && (
                  <div className="truncate text-[11px] text-slate-500">
                    Último: {latestCartItem.quantity}x {latestCartItem.itemName}
                  </div>
                )}
              </button>

              <button
                type="button"
                onClick={() => setMobilePane('ticket')}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap shrink-0 tabular-nums"
              >
                <ShoppingCart className="h-3.5 w-3.5" />
                <span>Cobrar {formatCLP(totalCLP)}</span>
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[11px] text-slate-500 tabular-nums">
                  {totalUnitsInCart} {totalUnitsInCart === 1 ? 'ítem' : 'ítems'}
                  {paymentMethod === 'efectivo' && totalCLP > 0 && (
                    <span className={`ml-1.5 font-semibold ${cashShort ? 'text-red-700' : 'text-emerald-700'}`}>
                      · {cashShort ? `Faltan ${formatCLP(Math.abs(changeCLP))}` : `Vuelto ${formatCLP(changeCLP)}`}
                    </span>
                  )}
                </div>
                <div className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                  Total {formatCLP(totalCLP)}
                </div>
              </div>

              <button
                type="button"
                disabled={submitting || cashShort}
                onClick={() => void handleCheckout()}
                className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 whitespace-nowrap shrink-0 tabular-nums"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{submitting ? 'Procesando...' : `Pagar ${formatCLP(totalCLP)}`}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
