import { useState, useEffect, useMemo, useRef, lazy, Suspense } from "react";
import { Printer, Store, Loader2, CheckCircle, Package, RefreshCw, AlertTriangle, Trash2 } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { BottomNav } from "@/components/BottomNav";
import { useToast } from "@/hooks/use-toast";
import { useShoppingList } from "@/hooks/useShoppingList";
import { useInstacart } from "@/hooks/useInstacart";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { PantryItem } from "@/types/pantry";
import { filterShoppingListByPantry } from "@/utils/pantryUtils";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { LoadingScreen } from "@/components/LoadingScreen";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const StoreSelectionDialog = lazy(() => import("@/components/StoreSelectionDialog").then(m => ({ default: m.StoreSelectionDialog })));
const InstacartButton = lazy(() => import("@/components/InstacartButton").then(m => ({ default: m.InstacartButton })));
const InstacartAttribution = lazy(() => import("@/components/InstacartAttribution").then(m => ({ default: m.InstacartAttribution })));

interface ShoppingItem {
  id: number;
  item: string;
  amount?: string;
  checked: boolean;
  recipes?: string[];
}

interface Category {
  emoji: string;
  name: string;
  items: ShoppingItem[];
}

const categorizeItem = (itemName: string): { emoji: string; name: string } => {
  const name = itemName.toLowerCase();
  
  if (name.includes('beef') || name.includes('chicken') || name.includes('pork') || name.includes('steak') || name.includes('fish') || name.includes('shrimp') || name.includes('salmon') || name.includes('turkey') || name.includes('lamb')) {
    return { emoji: '🥩', name: 'PROTEINS' };
  }
  if (name.includes('cheese') || name.includes('milk') || name.includes('butter') || name.includes('cream') || name.includes('yogurt') || name.includes('sour cream')) {
    return { emoji: '🧀', name: 'DAIRY' };
  }
  if (name.includes('lettuce') || name.includes('tomato') || name.includes('pepper') || name.includes('onion') || name.includes('apple') || name.includes('banana') || name.includes('carrot') || name.includes('broccoli') || name.includes('spinach') || name.includes('avocado') || name.includes('cucumber') || name.includes('mushroom')) {
    return { emoji: '🥬', name: 'PRODUCE' };
  }
  if (name.includes('pasta') || name.includes('rice') || name.includes('bread') || name.includes('tortilla') || name.includes('noodle') || name.includes('bun')) {
    return { emoji: '🌾', name: 'GRAINS & BREAD' };
  }
  if (name.includes('salt') || name.includes('pepper') || name.includes('garlic') || name.includes('basil') || name.includes('cumin') || name.includes('oregano') || name.includes('thyme') || name.includes('paprika') || name.includes('cinnamon')) {
    return { emoji: '🌶️', name: 'SPICES & HERBS' };
  }
  if (name.includes('oil') || name.includes('sauce') || name.includes('flour') || name.includes('sugar') || name.includes('vinegar') || name.includes('stock') || name.includes('broth') || name.includes('can')) {
    return { emoji: '🥫', name: 'PANTRY' };
  }
  return { emoji: '🍖', name: 'OTHER' };
};

type GroceryPricing = { owner: string | null; budget: string; estimates: Record<string, string> };
const emptyPricing = (owner: string | null = null): GroceryPricing => ({ owner, budget: '', estimates: {} });
const priceKey = (item: ShoppingItem): string => JSON.stringify([item.id, item.item.trim().toLowerCase(), (item.amount || '').trim()]);

/** Prices are user-entered line totals, not store quotes. Blank and invalid values are unknown. */
export const parseEstimateCents = (raw: string | undefined): number | null => {
  const value = (raw || '').trim();
  if (!/^(?:\d{1,6}(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return null;
  const cents = Math.round(Number(value) * 100);
  return Number.isSafeInteger(cents) && cents >= 0 ? cents : null;
};

export const summarizeGroceryEstimates = (items: ShoppingItem[], estimates: Record<string, string>) => {
  let cents = 0, priced = 0, unknown = 0;
  for (const item of items) {
    if (item.checked) continue;
    const price = parseEstimateCents(estimates[priceKey(item)]);
    if (price === null) unknown++;
    else { cents += price; priced++; }
  }
  return { cents, priced, unknown };
};
const dollars = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const validPriceInput = (value: string) => /^\d{0,6}(?:\.\d{0,2})?$/.test(value);
const pricingStorageKey = (owner: string) => 'quickdish.grocery-estimates.v1.' + owner;
export const readGroceryPricing = (raw: string | null, owner: string): GroceryPricing => {
  try {
    if (!raw) return emptyPricing(owner);
    const parsed = JSON.parse(raw);
    const entries = Object.entries(parsed?.estimates || {}).filter(([key, value]) => key.startsWith('[') && typeof value === 'string' && validPriceInput(value));
    return { owner, budget: typeof parsed?.budget === 'string' && validPriceInput(parsed.budget) ? parsed.budget : '', estimates: Object.fromEntries(entries.slice(0, 1000)) as Record<string, string> };
  } catch { return emptyPricing(owner); }
};

/** Share only remaining shopping entries, never account information or personal notes. */
export const formatGroceryShare = (items: ShoppingItem[]): string => {
  const rows = items.filter(item => !item.checked).map(item => '- ' + [item.amount, item.item].filter(Boolean).join(' ').replace(/[\r\n]+/g, ' '));
  return rows.length ? 'QuickDish shopping list\n' + rows.join('\n') : '';
};
const escapePrintText = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] || char));

type SharedGrocery = { item: string; amount?: string };
const grocerySnapshotHeader = 'QuickDish grocery snapshot v1\n';
export const parseGrocerySnapshot = (text: string): SharedGrocery[] | null => {
  const raw = text.trim();
  if (raw.length > 50000 || !raw.startsWith(grocerySnapshotHeader)) return null;
  try {
    const parsed: unknown = JSON.parse(raw.slice(grocerySnapshotHeader.length));
    if (!Array.isArray(parsed) || !parsed.length || parsed.length > 200) return null;
    const names = new Set<string>();
    const result: SharedGrocery[] = [];
    for (const row of parsed) {
      if (!row || typeof row.item !== 'string' || !row.item.trim() || row.item.length > 180 || (row.amount !== undefined && (typeof row.amount !== 'string' || row.amount.length > 100))) return null;
      const item = row.item.trim().replace(/\s+/g, ' ');
      const key = item.toLowerCase();
      if (names.has(key)) continue;
      names.add(key);
      result.push({ item, amount: typeof row.amount === 'string' ? row.amount.trim().replace(/\s+/g, ' ') : '' });
    }
    return result;
  } catch { return null; }
};
export const formatImportableGroceryList = (items: ShoppingItem[]): string | null => {
  const snapshot = grocerySnapshotHeader + JSON.stringify(items.filter(item => !item.checked).map(item => ({ item: item.item, amount: item.amount || '' })));
  return parseGrocerySnapshot(snapshot) ? snapshot : null;
};
export const newGrocerySnapshotItems = (items: SharedGrocery[], current: ShoppingItem[]): SharedGrocery[] => {
  const names = new Set(current.map(item => item.item.trim().replace(/\s+/g, ' ').toLowerCase()));
  return items.filter(item => !names.has(item.item.trim().replace(/\s+/g, ' ').toLowerCase()));
};

export const parseManualGrocery = (name: string, quantity: string): { item: string; amount: string } | null => {
  const item = name.trim().replace(/\s+/g, ' ');
  const amount = quantity.trim().replace(/\s+/g, ' ');
  return item && item.length <= 180 && amount.length <= 100 ? { item, amount } : null;
};

const Shopping = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { 
    shoppingList, 
    loading,
    saving,
    appendItems,
    addItems,
    syncError, 
    toggleItem, 
    removeItem: removeFromList, 
    clearCompleted, 
    forceSync
  } = useShoppingList();
  
  const [pantryItems, setPantryItems] = useState<string[]>([]);
  const [pantryLoading, setPantryLoading] = useState(true);
  const [showClearDialog, setShowClearDialog] = useState(false);
  const [hidePantryItems, setHidePantryItems] = useState(false);
  const [showStoreDialog, setShowStoreDialog] = useState(false);
  const [creatingInstacartList, setCreatingInstacartList] = useState(false);
  const [swipedItemId, setSwipedItemId] = useState<number | null>(null);
  const [touchStart, setTouchStart] = useState<number | null>(null);
  const [touchEnd, setTouchEnd] = useState<number | null>(null);
  const { toast } = useToast();
  const { createShoppingListLink } = useInstacart();
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const [pantryOwner, setPantryOwner] = useState<string | null>(null);
  const [pricing, setPricing] = useState<GroceryPricing>(() => emptyPricing());
  const [priceStorageFailed, setPriceStorageFailed] = useState(false);
  const [shareText, setShareText] = useState('');
  const [snapshotText, setSnapshotText] = useState('');
  const [importText, setImportText] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualAmount, setManualAmount] = useState('');
  const [manualAdding, setManualAdding] = useState(false);
  const manualLock = useRef(false);
  const [importing, setImporting] = useState(false);
  const importLock = useRef(false);
  const parsedSnapshot = useMemo(() => importText.trim() ? parseGrocerySnapshot(importText) : null, [importText]);
  const importPreview = useMemo(() => parsedSnapshot ? newGrocerySnapshotItems(parsedSnapshot, shoppingList) : [], [parsedSnapshot, shoppingList]);
  const activeOwner = user?.id || null;
  const checklistBlocked = Boolean(activeOwner && (loading || syncError));
  const shareOwnerRef = useRef(activeOwner);
  shareOwnerRef.current = activeOwner;
  const currentPricing = pricing.owner === activeOwner ? pricing : emptyPricing(activeOwner);

  useEffect(() => {
    setShareText('');
    setSnapshotText('');
    setImportText('');
    setManualName('');
    setManualAmount('');
    setManualAdding(false);
    setImporting(false);
    setShowClearDialog(false);
    setPriceStorageFailed(false);
    if (!activeOwner) { setPricing(emptyPricing()); return; }
    try { setPricing(readGroceryPricing(localStorage.getItem(pricingStorageKey(activeOwner)), activeOwner)); }
    catch { setPricing(emptyPricing(activeOwner)); setPriceStorageFailed(true); }
  }, [activeOwner]);

  useEffect(() => {
    if (!activeOwner || pricing.owner !== activeOwner) return;
    try { localStorage.setItem(pricingStorageKey(activeOwner), JSON.stringify({ budget: pricing.budget, estimates: pricing.estimates })); }
    catch { setPriceStorageFailed(true); }
  }, [activeOwner, pricing]);

  const updateEstimate = (item: ShoppingItem, value: string) => {
    if (!activeOwner || !validPriceInput(value)) return;
    setPricing(prev => prev.owner === activeOwner ? { ...prev, estimates: { ...prev.estimates, [priceKey(item)]: value } } : prev);
  };
  const updateBudget = (value: string) => {
    if (!activeOwner || !validPriceInput(value)) return;
    setPricing(prev => prev.owner === activeOwner ? { ...prev, budget: value } : prev);
  };
  const priceSummary = useMemo(() => summarizeGroceryEstimates(shoppingList, currentPricing.estimates), [shoppingList, currentPricing.estimates]);
  const budgetCents = parseEstimateCents(currentPricing.budget);

  const shareRemaining = async () => {
    const message = formatGroceryShare(shoppingList);
    if (!message) { toast({ title: 'Nothing left to share' }); return; }
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share({ title: 'QuickDish shopping list', text: message });
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(message);
        if (shareOwnerRef.current === activeOwner) toast({ title: 'Shopping list copied', description: 'Paste it into a message to your household.' });
        return;
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
    }
    if (shareOwnerRef.current === activeOwner) setShareText(message);
  };

  const copyImportableList = async () => {
    if (!activeOwner) return;
    const snapshot = formatImportableGroceryList(shoppingList);
    if (!snapshot) { toast({ title: 'Cannot create a snapshot', description: 'Only nonempty lists of up to 200 valid entries can be exported.' }); return; }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(snapshot);
        if (shareOwnerRef.current === activeOwner) toast({ title: 'Importable list copied', description: 'Send it to a household member so they can paste it into QuickDish.' });
        return;
      }
    } catch { /* show manual copy field instead */ }
    if (shareOwnerRef.current === activeOwner) setSnapshotText(snapshot);
  };

  const importSharedList = async () => {
    if (!activeOwner || importLock.current || loading || saving || syncError || !importPreview.length) return;
    const owner = activeOwner;
    importLock.current = true;
    setImporting(true);
    try {
      const added = await appendItems(importPreview);
      if (shareOwnerRef.current === owner && added) {
        setImportText('');
        toast({ title: 'Shared groceries added', description: 'Your existing list was kept.' });
      }
    } finally {
      importLock.current = false;
      if (shareOwnerRef.current === owner) setImporting(false);
    }
  };

  const addManualGrocery = async () => {
    const grocery = parseManualGrocery(manualName, manualAmount);
    if (!grocery || manualLock.current || checklistBlocked || saving) return;
    const owner = activeOwner;
    manualLock.current = true;
    setManualAdding(true);
    try {
      const entries = [grocery];
      if (owner) {
        if (!await appendItems(entries)) return;
      } else addItems(entries);
      if (shareOwnerRef.current !== owner) return;
      setManualName(''); setManualAmount('');
      if (owner) toast({ title: 'Grocery added to your list' });
    } finally {
      manualLock.current = false;
      if (shareOwnerRef.current === owner) setManualAdding(false);
    }
  };

  // Pantry names are only a display filter. Never delete groceries in response to pantry changes.
  useEffect(() => {
    let active = true;
    setPantryItems([]);
    setPantryOwner(null);
    setHidePantryItems(false);
    setPantryLoading(Boolean(user));
    if (!user) return;
    const owner = user.id;
    const updateNames = (value: unknown) => {
      if (!active) return;
      setPantryItems(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())) : []);
      setPantryOwner(owner);
      setPantryLoading(false);
    };
    const load = async () => {
      try {
        const { data, error } = await supabase.from('profiles').select('pantry_items').eq('id', owner).single();
        if (error) throw error;
        updateNames(data?.pantry_items);
      } catch { if (active) setPantryLoading(false); }
    };
    void load();
    const channel = supabase.channel('pantry-changes-' + owner).on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles', filter: 'id=eq.' + owner }, payload => {
      if (payload.new) updateNames((payload.new as { pantry_items?: unknown }).pantry_items);
    }).subscribe();
    return () => { active = false; supabase.removeChannel(channel); };
  }, [user?.id]);

  const { displayList, hiddenCount } = useMemo(() => {
    const names = pantryOwner === user?.id ? pantryItems : [];
    const formatted: PantryItem[] = names.map(name => ({ id: 'pantry-' + name, name, quantity: 1, unit: 'unit', category: 'other', addedDate: new Date().toISOString() }));
    const { filtered, removed } = filterShoppingListByPantry(shoppingList, formatted);
    return { displayList: hidePantryItems ? filtered : shoppingList, hiddenCount: removed.length };
  }, [shoppingList, pantryItems, pantryOwner, user?.id, hidePantryItems]);

  // Check for all items checked with debounce (memoized to prevent loops)
  const allChecked = useMemo(() => 
    shoppingList.length > 0 && shoppingList.every(item => item.checked),
    [shoppingList]
  );

  useEffect(() => {
    // Clear any existing timer
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    if (allChecked && !showClearDialog) {
      // Wait 1 second before showing modal
      debounceTimerRef.current = setTimeout(() => {
        setShowClearDialog(true);
      }, 1000);
    }

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [allChecked]); // Only depend on allChecked, not showClearDialog to prevent loop

  const handleSelectAll = () => {
    const allItemsChecked = displayList.every(item => item.checked);
    displayList.forEach(item => {
      if (allItemsChecked && item.checked) {
        toggleItem(item.id); // Uncheck all
      } else if (!allItemsChecked && !item.checked) {
        toggleItem(item.id); // Check all
      }
    });
  };

  const removeItem = (id: number) => {
    removeFromList(id);
    setSwipedItemId(null);
  };

  const handleClearCompleted = () => {
    clearCompleted();

  };

  const handleClearAll = () => {
    clearCompleted();
    setShowClearDialog(false);

  };

  const handlePrint = () => {
    // Create a print-friendly window
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      toast({ 
        title: "Print blocked", 
        description: "Please allow popups to print your shopping list",
        variant: "destructive"
      });
      return;
    }

    // Generate HTML for print view
    const printContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>QuickDish Shopping List</title>
        <style>
          @media print {
            body { margin: 0; padding: 20px; }
            .no-print { display: none !important; }
          }
          body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            padding: 20px;
            max-width: 800px;
            margin: 0 auto;
          }
          h1 {
            text-align: center;
            color: #047857;
            margin-bottom: 30px;
            font-size: 28px;
          }
          .back-button {
            position: fixed;
            top: 60px;
            left: 20px;
            background: #047857;
            color: white;
            border: none;
            padding: 12px;
            border-radius: 50%;
            width: 48px;
            height: 48px;
            font-size: 24px;
            font-weight: 600;
            cursor: pointer;
            z-index: 1000;
            box-shadow: 0 2px 8px rgba(0,0,0,0.2);
            display: flex;
            align-items: center;
            justify-content: center;
            line-height: 1;
          }
          .back-button:hover {
            background: #065f46;
          }
          @media print {
            .back-button { display: none; }
          }
          table {
            width: 100%;
            border-collapse: collapse;
            margin-top: 20px;
          }
          th, td {
            border: 1px solid #ddd;
            padding: 12px;
            text-align: left;
          }
          th {
            background-color: #047857;
            color: white;
            font-weight: bold;
          }
          tr:nth-child(even) {
            background-color: #f9fafb;
          }
          .checked {
            text-decoration: line-through;
            color: #9ca3af;
          }
        </style>
      </head>
      <body>
        <button class="back-button" onclick="handleBack()" aria-label="Back to App">←</button>
        <script>
          function handleBack() {
            try {
              if (window.opener && !window.opener.closed) {
                window.opener.location.href = window.location.origin + '/shopping';
                window.close();
              } else {
                window.location.href = window.location.origin + '/shopping';
              }
            } catch (e) {
              window.location.href = window.location.origin + '/shopping';
            }
          }
        </script>
        <h1>QuickDish Shopping List</h1>
        <table>
          <thead>
            <tr>
              <th style="width: 50px;">✓</th>
              <th>Item</th>
              <th>Amount</th>
              <th>For Recipe</th>
            </tr>
          </thead>
          <tbody>
            ${displayList.map(item => `
              <tr class="${item.checked ? 'checked' : ''}">
                <td style="text-align: center;">${item.checked ? '✓' : ''}</td>
                <td>${escapePrintText(item.item)}</td>
                <td>${escapePrintText(item.amount)}</td>
                <td>${escapePrintText(item.recipes?.join(', '))}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
        <script>
          window.onload = function() {
            setTimeout(() => {
              window.print();
            }, 250);
          };
        </script>
      </body>
      </html>
    `;

    printWindow.document.write(printContent);
    printWindow.document.close();
    
    toast({ title: "Print dialog opened" });
  };

  const handleShopOnline = async () => {
    // Create Instacart shopping list link
    const remaining = displayList.filter(item => !item.checked);
    if (remaining.length === 0) {
      toast({
        title: "Empty list",
        description: "Add unchecked items to your shopping list first",
        variant: "destructive"
      });
      return;
    }

    setCreatingInstacartList(true);
    try {
      const instacartUrl = await createShoppingListLink(remaining, "QuickDish Shopping List");
      
      if (instacartUrl) {
        // Open Instacart in new tab
        window.open(instacartUrl, '_blank');
        toast({
          title: "Opening Instacart",
          description: "Your shopping list has been loaded on Instacart",
        });
      }
    } catch (error) {
      console.error('Failed to create Instacart list:', error);
    } finally {
      setCreatingInstacartList(false);
    }
  };

  const handleShopOnlineOtherStores = () => {
    setShowStoreDialog(true);
  };

  // Swipe handlers
  const handleTouchStart = (e: React.TouchEvent, itemId: number) => {
    setTouchEnd(null);
    setTouchStart(e.targetTouches[0].clientX);
  };

  const handleTouchMove = (e: React.TouchEvent, itemId: number) => {
    setTouchEnd(e.targetTouches[0].clientX);
  };

  const handleTouchEnd = (itemId: number) => {
    if (!touchStart || !touchEnd) return;
    
    const distance = touchStart - touchEnd;
    const isLeftSwipe = distance > 50; // Minimum swipe distance
    
    if (isLeftSwipe) {
      setSwipedItemId(itemId);
    } else {
      setSwipedItemId(null);
    }
  };


  // Group items by category
  const categorizedItems = useMemo(() => {
    const categories: { [key: string]: Category } = {};
    
    displayList.forEach(item => {
      const category = categorizeItem(item.item);
      const key = category.name;
      
      if (!categories[key]) {
        categories[key] = {
          emoji: category.emoji,
          name: category.name,
          items: []
        };
      }
      categories[key].items.push(item);
    });
    
    return Object.values(categories).sort((a, b) => a.name.localeCompare(b.name));
  }, [displayList]);

  const totalItems = displayList.length;
  const checkedItems = displayList.filter(item => item.checked).length;
  const progressPercentage = totalItems > 0 ? (checkedItems / totalItems) * 100 : 0;
  const isIndeterminate = checkedItems > 0 && checkedItems < totalItems;
  const isAllChecked = totalItems > 0 && checkedItems === totalItems;

  // Show loading screen immediately on first load
  if (loading && shoppingList.length === 0) {
    return <LoadingScreen message="Loading your shopping list..." delay={0} />;
  }

  return (
    <>
      <div className="min-h-screen pb-20 bg-background">
        {/* Header with Orange Gradient */}
        <div className="bg-gradient-to-r from-[#047857] to-[#065f46] text-white px-5 py-6">
          <div className="flex items-center justify-between mb-3">
            <h1 className="text-3xl font-bold">Shopping List</h1>
            
            {/* Force Sync Button - shows when there's a sync error */}
            {syncError && (
              <button
                onClick={forceSync}
                className="flex items-center gap-2 px-3 py-1.5 bg-white/20 hover:bg-white/30 rounded-lg text-sm font-medium transition-all"
                title="Force refresh from database"
              >
                <RefreshCw className="w-4 h-4" />
                Force Sync
              </button>
            )}
          </div>
          
          {/* Sync Error Warning */}
          {syncError && (
            <div className="mb-3 p-2.5 bg-yellow-500/20 border border-yellow-300/30 rounded-lg flex items-start gap-2 text-sm">
              <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">
                  {syncError === 'timeout' && 'Working Offline'}
                  {syncError === 'conflict' && 'Data Conflict Detected'}
                  {syncError === 'error' && 'Working Offline'}
                  {syncError === 'no-cache' && 'Connection Issue'}
                </div>
                <div className="text-xs opacity-90">
                  {syncError === 'timeout' && 'Connection slow. Refresh and verify your edits before continuing.'}
                  {syncError === 'conflict' && 'List was modified on another device. Click Force Sync to reload.'}
                  {syncError === 'error' && 'Refresh and verify your edits before continuing.'}
                  {syncError === 'no-cache' && 'Reconnect and refresh before editing your list.'}
                </div>
              </div>
            </div>
          )}
          
          {/* Progress Bar */}
         </div>

        <section className="mx-5 my-4 rounded-2xl border border-border bg-card p-4 space-y-3">
          <h2 className="font-semibold text-lg">Add groceries</h2>
          <form onSubmit={event => { event.preventDefault(); void addManualGrocery(); }} className="space-y-3">
            <label className="block text-sm font-medium" htmlFor="manual-grocery-name">Item name<input id="manual-grocery-name" value={manualName} onChange={event => setManualName(event.target.value)} maxLength={180} required disabled={manualAdding || checklistBlocked} placeholder="e.g. Bananas" className="mt-1 block w-full rounded-xl border bg-background px-3 py-2" /></label>
            <div className="flex items-end gap-2"><label className="flex-1 min-w-0 text-sm font-medium" htmlFor="manual-grocery-amount">Amount (optional)<input id="manual-grocery-amount" value={manualAmount} onChange={event => setManualAmount(event.target.value)} maxLength={100} disabled={manualAdding || checklistBlocked} placeholder="e.g. 2 lb" className="mt-1 block w-full rounded-xl border bg-background px-3 py-2" /></label><button type="submit" disabled={!manualName.trim() || manualAdding || checklistBlocked || saving} className="rounded-xl bg-emerald-700 text-white font-semibold px-4 py-2.5 disabled:opacity-50">{manualAdding ? 'Adding…' : 'Add item'}</button></div>
            {saving && <p role="status" className="text-xs text-muted-foreground">Saving changes…</p>}
          </form>
        </section>
        {activeOwner && <section className="mx-5 my-4 rounded-2xl border border-border bg-card p-4 space-y-3">
          <details><summary className="cursor-pointer font-semibold">Household grocery sharing</summary>
            <p className="text-xs text-muted-foreground my-2">Send unchecked groceries to another QuickDish user. This creates a copy, not a live shared account.</p>
            <button type="button" onClick={copyImportableList} disabled={loading || !shoppingList.some(item => !item.checked)} className="rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-50">Copy importable list</button>
            {snapshotText && <div className="mt-2 space-y-1"><label htmlFor="household-copy" className="text-xs">Select and copy this snapshot</label><textarea id="household-copy" readOnly value={snapshotText} rows={4} onFocus={e => e.target.select()} className="w-full rounded-lg border p-2 text-sm bg-background" /><button type="button" className="text-sm" onClick={() => setSnapshotText('')}>Close</button></div>}
            <label htmlFor="household-import" className="block mt-4 text-sm font-medium">Import someone else's list</label>
            <textarea id="household-import" value={importText} disabled={importing} onChange={event => setImportText(event.target.value)} maxLength={50000} placeholder="Paste the QuickDish grocery snapshot here" rows={4} className="w-full mt-2 rounded-lg border bg-background p-2 text-sm" />
            {importText.trim() && !parsedSnapshot && <p role="alert" className="text-xs text-destructive">This is not a valid QuickDish grocery snapshot. Ask the sender to use Copy importable list.</p>}
            {parsedSnapshot && <div className="space-y-2 mt-2"><p className="text-sm font-medium">{importPreview.length} new items · {parsedSnapshot.length - importPreview.length} already on your list</p>{importPreview.length > 0 && <ul className="max-h-40 overflow-auto rounded-lg border p-2 text-sm space-y-1">{importPreview.map(item => <li key={item.item}>{item.amount ? item.amount + ' ' : ''}{item.item}</li>)}</ul>}<button type="button" onClick={importSharedList} disabled={loading || saving || importing || !!syncError || !importPreview.length} className="rounded-lg bg-emerald-700 px-3 py-2 text-white text-sm font-medium disabled:opacity-50">{importing ? 'Adding groceries…' : 'Add new items to my list'}</button><p className="text-xs text-muted-foreground">Existing names are skipped, even if checked. Review quantities before shopping.</p></div>}
          </details>
        </section>}
        {shoppingList.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <div className="text-6xl mb-4">🛒</div>
            <p className="text-gray-600 text-lg">
              Your shopping list is empty. Add groceries above or add ingredients from a recipe.
            </p>
          </div>
        ) : (
          <>
            <section className="mx-5 my-4 rounded-2xl border border-border bg-card p-4 space-y-3">
              <div className="flex items-center justify-between gap-3"><h2 className="font-semibold text-lg">Grocery budget</h2><button type="button" onClick={shareRemaining} disabled={!shoppingList.some(item => !item.checked)} className="rounded-xl border px-3 py-2 text-sm font-medium disabled:opacity-50">Share remaining list</button></div>
              <div className="grid grid-cols-2 gap-3 items-end"><div><p className="text-xs text-muted-foreground">Estimated remaining subtotal</p><p className="text-2xl font-bold tabular-nums">{priceSummary.priced ? dollars(priceSummary.cents) : '—'}</p></div><label className="text-xs text-muted-foreground">Budget (USD)<input inputMode="decimal" aria-label="Remaining grocery budget in dollars" value={currentPricing.budget} onChange={event => updateBudget(event.target.value)} placeholder="Optional" className="mt-1 w-full rounded-lg border bg-background px-3 py-2 text-sm text-foreground" /></label></div>
              <p className="text-xs text-muted-foreground">{priceSummary.priced} priced · {priceSummary.unknown} unpriced. Estimates are entered by you for each entire grocery line. Totals exclude checked items, taxes and fees; prices are not live store quotes.</p>
              {budgetCents !== null && <p role="status" className={'text-sm font-semibold ' + (priceSummary.cents > budgetCents ? 'text-destructive' : 'text-emerald-700')}>{priceSummary.cents > budgetCents ? dollars(priceSummary.cents - budgetCents) + ' above budget' : dollars(budgetCents - priceSummary.cents) + ' of budget remaining' }{priceSummary.unknown > 0 ? ' (partial estimate)' : ''}</p>}
              {priceStorageFailed && <p role="status" className="text-xs text-amber-700">Estimates could not be saved on this device.</p>}
              <details className="rounded-xl bg-muted/40 px-3 py-2"><summary className="cursor-pointer font-medium text-sm">Enter or update item costs</summary><p className="my-2 text-xs text-muted-foreground">Saved on this device for your account. A changed quantity needs a new estimate.</p><div className="space-y-2">{shoppingList.filter(item => !item.checked).map(item => <label key={priceKey(item)} className="flex items-center gap-3 justify-between text-sm"><span className="min-w-0 flex-1">{item.amount && item.amount + ' '}{item.item}</span><input inputMode="decimal" aria-label={'Estimated cost for ' + item.item} placeholder="$0.00" value={currentPricing.estimates[priceKey(item)] || ''} onChange={event => updateEstimate(item, event.target.value)} className="w-24 rounded-lg border bg-background px-2 py-2 text-right" /></label>)}</div></details>
              {shareText && <div className="space-y-2"><label className="text-sm font-medium" htmlFor="shopping-share">Copy and share this snapshot</label><textarea id="shopping-share" readOnly value={shareText} rows={5} className="w-full rounded-lg border bg-background p-2 text-sm" onFocus={event => event.target.select()} /><button type="button" className="text-sm text-muted-foreground" onClick={() => setShareText('')}>Close</button></div>}
              <p className="text-xs text-muted-foreground">Sharing sends a text snapshot; recipients do not receive access to your account or live list.</p>
            </section>
            {/* Shopping Modes Explanation */}
            <div className="px-5 pt-5">
              <div className="bg-emerald-50 border-l-4 border-emerald-700 p-4 mb-6 rounded">
                <p className="text-sm font-semibold text-gray-800 mb-2">📋 Two ways to shop:</p>
                <ul className="text-sm text-gray-700 space-y-2">
                  <li className="flex items-start">
                    <span className="mr-2">✓</span>
                    <span>
                      <strong>In-Store Shopping:</strong> Check off items as you collect them in the store
                    </span>
                  </li>
                  <li className="flex items-start">
                    <span className="mr-2">🛒</span>
                    <span>
                      <strong>Instacart:</strong> Review current products and prices at your preferred store before you order
                    </span>
                  </li>
                </ul>
              </div>
            </div>

            {/* Action Bar */}
            <div className="bg-card px-5 py-4 flex gap-3 border-b border-border">
              <div className="flex-1">
                <Suspense fallback={<Skeleton className="w-full h-10" />}>
                  <InstacartButton
                    onClick={handleShopOnline}
                    loading={creatingInstacartList}
                    disabled={checklistBlocked || !displayList.some(item => !item.checked)}
                    className="w-full"
                  />
                </Suspense>
              </div>
              <button
                onClick={handlePrint}
                className="h-12 px-6 bg-white border-2 border-gray-200 rounded-xl font-medium text-gray-700 hover:bg-gray-50 transition-all dark:bg-card dark:border-border dark:text-foreground dark:hover:bg-muted/50"
              >
                <Printer className="w-4 h-4 inline mr-2" />
                Print
              </button>
            </div>

            {/* Instacart Attribution */}
            <div className="bg-gray-50 px-5 py-3 border-b border-gray-200">
              <div className="flex items-center justify-center">
                <Suspense fallback={<Skeleton className="w-10 h-10" />}>
                  <InstacartAttribution size="sm" />
                </Suspense>
              </div>
            </div>

            {/* In-Store Checklist Header */}
            <div className="px-5">
              <div className="mb-4">
                <h2 className="text-lg font-semibold text-gray-800 mb-2">🏪 In-Store Shopping Checklist</h2>
                <p className="text-sm text-gray-600 mb-4">Check items off as you shop</p>
              </div>
            </div>

            {/* Pantry Toggle */}
            <div className="bg-emerald-50 px-5 py-3.5 border-b border-emerald-200 flex items-center justify-between" data-pantry-toggle>
              <div className="flex items-center gap-3">
                <Switch
                  id="hide-pantry"
                  checked={hidePantryItems}
                  onCheckedChange={setHidePantryItems}
                  className="data-[state=checked]:bg-[#047857]"
                />
                <span className="text-sm font-medium text-emerald-800">
                  Hide pantry name matches {hiddenCount > 0 && `(${hiddenCount})`}
                </span>
              </div>
              <button
                onClick={() => navigate('/pantry')}
                className="text-sm font-medium text-[#047857] hover:text-[#065f46] transition-colors"
              >
                <Package className="w-4 h-4 inline mr-1" />
                Adjust Pantry
              </button>
            </div>

            {totalItems > 0 && (
              <div className="px-5 pt-3">
                <div className="bg-gray-200 h-1.5 rounded-full overflow-hidden mb-2">
                  <div
                    className="bg-[#047857] h-full transition-all duration-300"
                    style={{ width: `${progressPercentage}%` }}
                  />
                </div>
                <p className="text-sm text-gray-600 mb-3">
                  {checkedItems} of {totalItems} items checked
                </p>
              </div>
            )}

            {/* Pantry Loading Screen */}
            {pantryLoading && user && <p className="px-5 py-2 text-xs text-muted-foreground" role="status">Checking pantry names…</p>}

            {loading ? (
              // Show skeleton loaders while loading
              <div className="px-5 py-4 space-y-4">
                {[...Array(5)].map((_, i) => (
                  <div key={i} className="flex items-center gap-4">
                    <Skeleton className="w-7 h-7 rounded-md flex-shrink-0" />
                    <div className="flex-1 space-y-2">
                      <Skeleton className="h-5 w-3/4" />
                      <Skeleton className="h-4 w-1/2" />
                    </div>
                  </div>
                ))}
              </div>
            ) : displayList.length === 0 ? (
              <div className="px-5 py-12 text-center">
                <div className="text-6xl mb-4">✨</div>
                <p className="text-muted-foreground text-lg mb-2">
                  All visible groceries match pantry names. Check quantities before shopping.
                </p>
                <p className="text-sm text-muted-foreground">
                  Turn off the pantry filter to see all items. No groceries have been deleted.
                </p>
              </div>
            ) : (
              <>
                {/* Select All Checkbox */}
                <div className="bg-card px-5 py-4 border-b-2 border-border sticky top-0 z-20">
                  <button type="button" role="checkbox" aria-checked={isIndeterminate ? 'mixed' : isAllChecked} aria-label="Toggle all visible groceries" disabled={checklistBlocked}
                    onClick={handleSelectAll}
                    className="w-full flex items-center gap-3 cursor-pointer group text-left disabled:opacity-50"
                  >
                    <div
                      className={`
                        w-7 h-7 rounded-md border-2 flex items-center justify-center transition-all flex-shrink-0
                        ${isAllChecked
                          ? 'bg-[#047857] border-[#047857]' 
                          : isIndeterminate
                          ? 'bg-[#047857]/50 border-[#047857]'
                          : 'border-border group-hover:border-[#047857]'
                        }
                      `}
                    >
                      {isAllChecked && (
                        <span className="text-white text-base font-bold">✓</span>
                      )}
                      {isIndeterminate && (
                        <span className="text-white text-base font-bold">−</span>
                      )}
                    </div>
                    <span className="text-base font-semibold text-foreground">
                      {isAllChecked ? 'Uncheck All' : 'Check All Items'}
                    </span>
                    <span className="text-sm text-muted-foreground ml-auto">
                      {checkedItems}/{totalItems}
                    </span>
                  </button>
                </div>

                {/* Category Sections */}
                {categorizedItems.map((category) => (
              <div key={category.name}>
                {/* Category Header - Sticky */}
                <div className="bg-muted px-5 py-3 font-bold text-xs uppercase tracking-wide text-muted-foreground border-t-2 border-border border-b border-border sticky top-0 z-10">
                  {category.emoji} {category.name} ({category.items.length})
                </div>

                {/* Items in Category */}
                <div className="bg-card">
                  {category.items.map((item) => (
                    <div
                      key={item.id}
                      className="relative overflow-hidden"
                    >
                      {/* Delete button background */}
                      {swipedItemId === item.id && (
                        <div 
                          className="absolute right-0 top-0 bottom-0 bg-red-500 flex items-center justify-center px-6 cursor-pointer"
                          onClick={() => removeItem(item.id)}
                        >
                          <Trash2 className="w-5 h-5 text-white" />
                        </div>
                      )}
                      
                      {/* Item content with swipe */}
                      <div
                        className={`flex items-center gap-4 px-5 py-4 border-b border-border hover:bg-muted/50 transition-all bg-card ${
                          swipedItemId === item.id ? '-translate-x-20' : 'translate-x-0'
                        }`}
                        onTouchStart={(e) => handleTouchStart(e, item.id)}
                        onTouchMove={(e) => handleTouchMove(e, item.id)}
                        onTouchEnd={() => handleTouchEnd(item.id)}
                      >
                        {/* Checkbox - 22px */}
                        <button type="button" role="checkbox" aria-checked={item.checked} aria-label={item.item} disabled={checklistBlocked}
                          onClick={() => toggleItem(item.id)}
                          className={`
                            w-7 h-7 rounded-md border-2 flex items-center justify-center transition-all cursor-pointer flex-shrink-0
                            ${item.checked 
                              ? 'bg-[#047857] border-[#047857]' 
                              : 'border-border hover:border-[#047857]'
                            }
                          `}
                        >
                          {item.checked && (
                            <span className="text-white text-base font-bold" aria-hidden="true">✓</span>
                          )}
                        </button>
                        
                        {/* Item Content */}
                        <div className="flex-1 min-w-0">
                          <div className={`text-base font-medium ${item.checked ? 'line-through text-muted-foreground' : 'text-foreground'}`}>
                            {item.amount && <span className="text-muted-foreground">{item.amount} </span>}
                            {item.item}
                          </div>
                          {item.recipes && item.recipes.length > 0 && (
                            <div className="inline-block mt-1 px-2 py-0.5 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-500 text-xs rounded">
                              For: {item.recipes.join(', ')}
                            </div>
                          )}
                        </div>
                        <button type="button" disabled={checklistBlocked} aria-label={'Remove ' + item.item} onClick={() => removeItem(item.id)} className="shrink-0 rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-destructive disabled:opacity-50"><Trash2 size={18} aria-hidden="true" /></button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}

            {/* Quick Actions at Bottom */}
            {checkedItems > 0 && (
              <div className="bg-card px-5 py-4 border-t-2 border-border">
                <button
                  onClick={handleClearCompleted}
                  disabled={checklistBlocked}
                  className="w-full h-11 bg-muted text-foreground rounded-xl font-medium hover:bg-muted/80 transition-all"
                >
                  Clear Completed ({checkedItems})
                </button>
              </div>
            )}

          </>
        )}
          </>
        )}
      </div>
      
      <Suspense fallback={<LoadingScreen message="Loading store selection..." delay={0} />}>
        <StoreSelectionDialog
          open={showStoreDialog}
          onOpenChange={setShowStoreDialog}
        />
      </Suspense>
      
      <BottomNav />

      <AlertDialog open={showClearDialog} onOpenChange={setShowClearDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <div className="flex items-center gap-3 mb-2">
              <CheckCircle className="w-8 h-8 text-green-500" />
              <AlertDialogTitle className="text-2xl">Shopping Complete!</AlertDialogTitle>
            </div>
            <AlertDialogDescription className="text-base">
              All groceries were checked off. Clear completed groceries? Unchecked groceries will stay on your list.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel className="bg-gray-100 text-gray-700 hover:bg-gray-200 border-0">
              Keep List
            </AlertDialogCancel>
            <AlertDialogAction 
              onClick={handleClearAll}
              disabled={checklistBlocked}
              className="bg-[#047857] text-white hover:bg-[#065f46]"
            >
              Clear Completed
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};

export default Shopping;
