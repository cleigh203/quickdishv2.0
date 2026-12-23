import { useState, useEffect, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useScrollToTop } from "@/hooks/useScrollToTop";
import { Package, Plus, Search, Trash2, Minus, Camera, Barcode } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { BottomNav } from "@/components/BottomNav";
import { useToast } from "@/hooks/use-toast";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import { PantryItem, PANTRY_CATEGORIES, PantryCategory } from "@/types/pantry";
import { groupPantryByCategory, autoCategorizePantryItem, ingredientMatch } from "@/utils/pantryUtils";
import { BarcodeScanner } from "@/components/BarcodeScanner";
import { ManualBarcodeEntry } from "@/components/ManualBarcodeEntry";
import { useProductLookup } from "@/hooks/useProductLookup";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { LoadingScreen } from "@/components/LoadingScreen";
import { useAllRecipes } from "@/hooks/useAllRecipes";
import type { Json } from "@/integrations/supabase/types";

// The legacy name list stays authoritative for compatibility with older clients.
const inventoryNameKey = (name: string) => name.trim().toLowerCase();
const cleanText = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const cleanDate = (value: unknown): string | undefined => {
  const text = cleanText(value);
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
  const date = new Date(text + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text ? text : undefined;
};
export const availablePantryNames = (items: PantryItem[]): string[] => items.filter(item => item.quantity > 0).map(item => item.name.trim()).filter(Boolean);

export const reconcilePantryDetails = (names: string[], details: unknown): PantryItem[] => {
  const records: PantryItem[] = [];
  const usedIds = new Set<string>();
  if (Array.isArray(details)) for (const entry of details) {
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry as Record<string, unknown>;
    const name = cleanText(raw.name);
    if (!name) continue;
    let id = cleanText(raw.id) || 'pantry-detail-' + Date.now() + '-' + records.length;
    if (usedIds.has(id)) id += '-' + records.length;
    usedIds.add(id);
    const date = cleanDate(raw.expiration_date) || cleanDate(raw.expiryDate);
    const category = PANTRY_CATEGORIES.find(value => value.value === raw.category)?.value || autoCategorizePantryItem(name);
    records.push({ id, name, category, quantity: typeof raw.quantity === 'number' && Number.isFinite(raw.quantity) && raw.quantity >= 0 ? raw.quantity : 1, unit: cleanText(raw.unit) || 'unit', expiration_date: date, expiryDate: date, date_added: cleanText(raw.date_added), addedDate: cleanText(raw.addedDate), barcode: cleanText(raw.barcode), location: cleanText(raw.location), image_url: cleanText(raw.image_url) });
  }
  const available = records.filter(item => item.quantity > 0);
  const out: PantryItem[] = [];
  for (const nameValue of names) {
    const name = cleanText(nameValue);
    if (!name) continue;
    const index = available.findIndex(item => inventoryNameKey(item.name) === inventoryNameKey(name));
    if (index >= 0) {
      out.push({ ...available.splice(index, 1)[0], name });
    } else {
      const now = new Date().toISOString();
      out.push({ id: 'pantry-legacy-' + Date.now() + '-' + out.length, name, quantity: 1, unit: 'unit', category: autoCategorizePantryItem(name), date_added: now, addedDate: now });
    }
  }
  // Keep out-of-stock records for replenishing; they are excluded from the legacy available names.
  out.push(...records.filter(item => item.quantity === 0));
  return out;
};

const pantryCacheKey = (owner: string) => 'quickdish:pantry-details:' + owner;
const readPantryCache = (owner: string): unknown => {
  try { return JSON.parse(localStorage.getItem(pantryCacheKey(owner)) || 'null'); } catch { return null; }
};
const missingDetailsColumn = (error: { code?: string; message?: string } | null): boolean => Boolean(error && ['42703', 'PGRST204'].includes(error.code || '') && /pantry_details/i.test(error.message || ''));

export const daysUntilPantryDate = (value?: string, today = new Date()): number | null => {
  const text = cleanDate(value);
  if (!text) return null;
  const target = new Date(text + 'T00:00:00Z').getTime();
  const current = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((target - current) / 86400000);
};


const Pantry = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { lookupProduct, loading: lookingUpProduct } = useProductLookup();
  useScrollToTop();

  // Auth guard: redirect to login if not authenticated
  useEffect(() => {
    if (!user) {
      navigate('/auth');
    }
  }, [user, navigate]);

  const [pantryItems, setPantryItems] = useState<PantryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadedPantryOwner, setLoadedPantryOwner] = useState<string | null>(null);
  const [inventoryMode, setInventoryMode] = useState<"cloud" | "device" | null>(null);
  const [syncState, setSyncState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveRetry, setSaveRetry] = useState(0);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const lastQueued = useRef<string | null>(null);
  const revision = useRef(0);
  const activeOwner = useRef(user?.id);
  activeOwner.current = user?.id;
  const { allRecipes: recipeCatalog, isLoading: catalogLoading } = useAllRecipes(Boolean(user));
  const [searchQuery, setSearchQuery] = useState("");
  const [filterCategory, setFilterCategory] = useState<string>("all");
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [isManualBarcodeOpen, setIsManualBarcodeOpen] = useState(false);
  const [scannedBarcode, setScannedBarcode] = useState<string>("");
  const [newItem, setNewItem] = useState({
    name: "",
    quantity: "1",
    unit: "unit",
    category: "other" as PantryCategory,
    barcode: "",
    expiration_date: "",
  });
  const [editingItem, setEditingItem] = useState<PantryItem | null>(null);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);

  // First load confirmed ingredient names and optional structured details.
  useEffect(() => {
    let active = true;
    revision.current++;
    lastQueued.current = null;
    setLoading(true);
    setLoadedPantryOwner(null);
    setInventoryMode(null);
    setSyncState('idle');
    setPantryItems([]);
    const loadPantryItems = async () => {
      if (!user) { if (active) setLoading(false); return; }
      try {
        const response = await supabase.from('profiles').select('pantry_items, pantry_details').eq('id', user.id).single();
        let mode: 'cloud' | 'device' = 'cloud';
        let names: string[] = [];
        let details: unknown;
        if (missingDetailsColumn(response.error)) {
          // All names still sync on a database that has not received the additive migration.
          mode = 'device';
          const legacy = await supabase.from('profiles').select('pantry_items').eq('id', user.id).single();
          if (legacy.error) throw legacy.error;
          names = legacy.data?.pantry_items || [];
          details = readPantryCache(user.id);
        } else {
          if (response.error) throw response.error;
          names = response.data?.pantry_items || [];
          details = response.data?.pantry_details ?? readPantryCache(user.id);
        }
        if (!active) return;
        const items = reconcilePantryDetails(names, details);
        // Do not write inventory merely because it was loaded or parsed.
        lastQueued.current = JSON.stringify(items);
        setInventoryMode(mode);
        setPantryItems(items);
        setLoadedPantryOwner(user.id);
      } catch (error) {
        if (!active) return;
        console.error('Error loading pantry items:', error);
        toast({ title: 'Unable to load pantry', description: 'Refresh before editing your inventory.', variant: 'destructive' });
      } finally {
        if (active) setLoading(false);
      }
    };
    void loadPantryItems();
    return () => { active = false; };
  }, [user?.id]);

  // Serialize saves so a slower request cannot overwrite a newer change on this device.
  useEffect(() => {
    if (!user || loading || loadedPantryOwner !== user.id || !inventoryMode) return;
    const signature = JSON.stringify(pantryItems);
    if (signature === lastQueued.current) return;
    lastQueued.current = signature;
    const owner = user.id;
    const version = ++revision.current;
    const snapshot = JSON.parse(signature) as PantryItem[];
    const names = availablePantryNames(snapshot);
    const mode = inventoryMode;
    setSyncState('saving');
    saveChain.current = saveChain.current.catch(() => undefined).then(async () => {
      if (activeOwner.current !== owner || revision.current !== version) return;
      try {
        const changes = mode === 'cloud' ? { pantry_items: names, pantry_details: JSON.parse(signature) as Json } : { pantry_items: names };
        const { data, error } = await supabase.from('profiles').update(changes).eq('id', owner).select('id').single();
        if (error || data?.id !== owner) throw error || new Error('Pantry save not confirmed');
        // Use a separate per-account device cache only when remote structured storage is unavailable.
        if (mode === 'device') localStorage.setItem(pantryCacheKey(owner), signature);
        else { try { localStorage.removeItem(pantryCacheKey(owner)); } catch { /* optional cache cleanup */ } }
        if (activeOwner.current === owner && revision.current === version) setSyncState('saved');
      } catch (error) {
        if (activeOwner.current !== owner || revision.current !== version) return;
        console.error('Unable to save pantry:', error);
        lastQueued.current = null;
        setSyncState('error');
        toast({ title: 'Pantry changes not fully saved', description: 'Keep this page open and retry the save.', variant: 'destructive' });
      }
    });
  }, [pantryItems, user?.id, loading, loadedPantryOwner, inventoryMode, saveRetry]);

  // Event handlers
  const handleAddItem = () => {
    if (!newItem.name.trim()) {
      toast({ title: "Please enter an item name", variant: "destructive" });
      return;
    }

    const quantity = Number(newItem.quantity);
    if (!newItem.quantity.trim() || !Number.isFinite(quantity) || quantity < 0) {
      toast({ title: 'Enter a valid nonnegative quantity', variant: 'destructive' });
      return;
    }

    // Auto-categorize if category is 'other' or not set
    const category = newItem.category === 'other' || !newItem.category
      ? autoCategorizePantryItem(newItem.name.trim())
      : newItem.category;

    // Track a user-entered date, not an assumed food-safety expiration.
    const expirationDate = cleanDate(newItem.expiration_date);

    const item: PantryItem = {
      id: `pantry-${Date.now()}-${Math.random()}`,
      name: newItem.name.trim(),
      quantity,
      unit: newItem.unit.trim() || "unit",
      category: category,
      date_added: new Date().toISOString(),
      addedDate: new Date().toISOString(), // Legacy support
      expiration_date: expirationDate,
      expiryDate: expirationDate, // Legacy support
      barcode: newItem.barcode || undefined,
    };

    console.log('🌶️ Adding item:', item.name, 'Category:', category);

    // Check if it's paprika specifically
    if (item.name.toLowerCase().includes('paprika')) {
      console.log('⚠️ PAPRIKA DETECTED - Category being saved:', category);
    }

    setPantryItems(prev => [...prev, item]);
    toast({ title: `Added ${item.name} to pantry` });

    console.log('✅ Item added. Verifying...');
    console.log('Current pantry items:', pantryItems.length + 1);

    // Reset form
    setNewItem({
      name: "",
      quantity: "1",
      unit: "unit",
      category: "other",
      barcode: "",
      expiration_date: "",
    });
    setScannedBarcode("");
    setIsAddDialogOpen(false);
  };

  const handleEditItem = (item: PantryItem) => {
    setEditingItem(item);
    setNewItem({
      name: item.name,
      quantity: item.quantity.toString(),
      unit: item.unit,
      category: item.category,
      barcode: item.barcode || "",
      expiration_date: item.expiration_date || item.expiryDate || "",
    });
    setIsEditDialogOpen(true);
  };

  const handleUpdateItem = () => {
    if (!newItem.name.trim() || !editingItem) {
      toast({ title: "Please enter an item name", variant: "destructive" });
      return;
    }

    const quantity = Number(newItem.quantity);
    if (!newItem.quantity.trim() || !Number.isFinite(quantity) || quantity < 0) {
      toast({ title: "Enter a valid nonnegative quantity", variant: "destructive" });
      return;
    }
    const updatedItem: PantryItem = {
      ...editingItem,
      name: newItem.name.trim(),
      quantity,
      unit: newItem.unit.trim() || "unit",
      category: newItem.category as PantryCategory,
      expiration_date: cleanDate(newItem.expiration_date),
      expiryDate: cleanDate(newItem.expiration_date), // Legacy support
      barcode: newItem.barcode || undefined,
    };

    setPantryItems(prev => prev.map(item => item.id === editingItem.id ? updatedItem : item));
    toast({ title: `Updated ${updatedItem.name}` });

    // Reset form
    setNewItem({
      name: "",
      quantity: "1",
      unit: "unit",
      category: "other",
      barcode: "",
      expiration_date: "",
    });
    setEditingItem(null);
    setIsEditDialogOpen(false);
  };

  const handleDeleteItem = (id: string) => {
    const item = pantryItems.find(i => i.id === id);
    console.log('🗑️ Removing item from pantry:', item?.name);
    setPantryItems(prev => prev.filter(item => item.id !== id));
    toast({ title: "Removed from pantry" });
  };

  const handleUpdateQuantity = (id: string, delta: number) => {
    setPantryItems(prev => prev.map(item => {
      if (item.id === id) {
        const newQuantity = Math.max(0, item.quantity + delta);
        if (newQuantity === 0) {
          toast({ title: "Item quantity is now 0 - consider removing it" });
        }
        return { ...item, quantity: newQuantity };
      }
      return item;
    }));
  };

  const handleBulkDelete = () => {
    console.log('🗑️ Clearing entire pantry');
    setPantryItems([]);
    toast({ title: "Cleared entire pantry" });
  };

  const handleBarcodeScan = async (barcode: string) => {
    setScannedBarcode(barcode);
    toast({ title: "Looking up product...", description: `Barcode: ${barcode}` });

    const productInfo = await lookupProduct(barcode);

    if (productInfo) {
      // Auto-fill the form with product info
      setNewItem({
        name: productInfo.brand 
          ? `${productInfo.brand} ${productInfo.name}`
          : productInfo.name,
        quantity: "1",
        unit: "unit",
        category: productInfo.category,
        barcode: barcode,
        expiration_date: "",
      });
      setIsAddDialogOpen(true);
      toast({
        title: "✓ Product found!",
        description: `${productInfo.name} - Barcode: ${barcode}`,
      });
    } else {
      // Product not found, open dialog with manual entry
      setNewItem({
        name: "",
        quantity: "1",
        unit: "unit",
        category: "other",
        barcode: barcode,
        expiration_date: "",
      });
      setIsAddDialogOpen(true);
      toast({
        title: "Product not found",
        description: `Barcode ${barcode} - Please enter details manually`,
        variant: "destructive",
      });
    }
  };

  const handleScanBarcode = async () => {
    console.log('🎯 Scan barcode button clicked');
    
    try {
      console.log('📱 Checking platform...');
      const { Capacitor } = await import('@capacitor/core');
      const isNative = Capacitor.isNativePlatform();
      console.log('Platform:', isNative ? 'NATIVE' : 'WEB');
      
      if (!isNative) {
        if (navigator.mediaDevices?.getUserMedia) {
          setIsScannerOpen(true);
        } else {
          toast({ title: 'Camera unavailable', description: 'You can still enter a product barcode manually.' });
          setIsManualBarcodeOpen(true);
        }
        return;
      }

      console.log('📷 Importing BarcodeScanner...');
      const { BarcodeScanner } = await import('@capacitor-community/barcode-scanner');
      console.log('✅ BarcodeScanner imported');
      
      console.log('🔐 Checking camera permission...');
      const status = await BarcodeScanner.checkPermission({ force: true });
      console.log('Permission status:', status);
      
      if (!status.granted) {
        console.log('❌ Permission denied');
        toast({
          title: "Camera permission denied",
          description: "Please enable camera access in device settings"
        });
        setIsManualBarcodeOpen(true);
        return;
      }
      
      console.log('✅ Permission granted');
      console.log('🎬 Hiding UI...');
      document.body.classList.add('scanner-active');
      document.querySelector('html')?.classList.add('scanner-active');
      document.querySelector('.pantry-page')?.classList.add('scanner-active');
      
      // Show cancel button
      const cancelButton = document.createElement('button');
      cancelButton.textContent = '✕ Cancel';
      cancelButton.className = 'scanner-cancel-button';
      cancelButton.style.cssText = `
        position: fixed;
        top: 20px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 99999;
        background: rgba(0, 0, 0, 0.8);
        color: white;
        padding: 12px 24px;
        border-radius: 24px;
        font-weight: 600;
        border: none;
        font-size: 16px;
      `;
      cancelButton.onclick = async () => {
        console.log('🚫 Cancel button clicked');
        try {
          await BarcodeScanner.stopScan();
        } catch {}
        document.body.classList.remove('scanner-active');
        document.querySelector('html')?.classList.remove('scanner-active');
        document.querySelector('.pantry-page')?.classList.remove('scanner-active');
        cancelButton.remove();
      };
      document.body.appendChild(cancelButton);
      
      console.log('🔧 Preparing scanner...');
      await BarcodeScanner.prepare();
      console.log('✅ Scanner prepared');
      
      console.log('📸 Starting scan...');
      // startScan returns a promise that resolves when a barcode is detected
      const result = await BarcodeScanner.startScan();
      console.log('Scan result received:', result);
      
      // Remove cancel button
      cancelButton.remove();
      
      // Cleanup
      console.log('🧹 Cleaning up...');
      await BarcodeScanner.stopScan();
      document.body.classList.remove('scanner-active');
      document.querySelector('html')?.classList.remove('scanner-active');
      document.querySelector('.pantry-page')?.classList.remove('scanner-active');
      
      if (result && result.hasContent && result.content) {
        console.log('✅ Barcode scanned:', result.content);
        await handleBarcodeScan(result.content);
      } else {
        console.log('⚠️ No barcode content in result:', result);
        toast({
          title: "No barcode detected",
          description: "Please try again or enter manually"
        });
        setIsManualBarcodeOpen(true);
      }
      
    } catch (error: any) {
      console.error('💥 Scanner error:', error);
      console.error('Error message:', error?.message);
      console.error('Error stack:', error?.stack);
      
      // Remove cancel button if it exists
      const cancelButton = document.querySelector('.scanner-cancel-button');
      if (cancelButton) {
        cancelButton.remove();
      }
      
      // Cleanup on error
      try {
        const { BarcodeScanner } = await import('@capacitor-community/barcode-scanner');
        await BarcodeScanner.stopScan();
      } catch (cleanupError) {
        console.error('Cleanup error:', cleanupError);
      }
      
      document.body.classList.remove('scanner-active');
      document.querySelector('html')?.classList.remove('scanner-active');
      document.querySelector('.pantry-page')?.classList.remove('scanner-active');
      
      toast({
        title: "Scanner error",
        description: error?.message || "Please try manual entry",
        variant: "destructive"
      });
      setIsManualBarcodeOpen(true);
    }
  };

  const handleCancelScan = async () => {
    try {
      const { BarcodeScanner } = await import('@capacitor-community/barcode-scanner');
      await BarcodeScanner.stopScan();
      document.body.classList.remove('scanner-active');
      document.querySelector('html')?.classList.remove('scanner-active');
      document.querySelector('.pantry-page')?.classList.remove('scanner-active');
    } catch (error) {
      console.error('Error stopping scanner:', error);
    }
  };

  // Filter items
  const filteredItems = pantryItems.filter(item => {
    const matchesSearch = item.name.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesCategory = filterCategory === "all" || item.category === filterCategory;
    return matchesSearch && matchesCategory;
  });

  const groupedItems = groupPantryByCategory(filteredItems);

  // Use the same shared catalog and current confirmed inventory, without refetching names on every edit.
  const recipesReady = useMemo(() => {
    if (loadedPantryOwner !== user?.id) return 0;
    const names = availablePantryNames(pantryItems);
    if (!names.length) return 0;
    return recipeCatalog.filter(recipe => Array.isArray(recipe.ingredients) && recipe.ingredients.length > 0 && recipe.ingredients.every(ingredient => typeof ingredient?.item === 'string' && ingredient.item.trim() && names.some(name => ingredientMatch(name, ingredient.item)))).length;
  }, [recipeCatalog, pantryItems, loadedPantryOwner, user?.id]);

  // Calculate stats
  const totalItems = pantryItems.filter(item => item.quantity > 0).length;
  const expiringSoon = pantryItems.filter(item => {
    const days = daysUntilPantryDate(item.expiration_date || item.expiryDate);
    return item.quantity > 0 && days !== null && days >= 0 && days <= 7;
  }).length;

  // Helper function to get category icon
  const getCategoryIcon = (category: string) => {
    const icons: Record<string, string> = {
      'produce': '🥬',
      'dairy': '🥛',
      'meat': '🥩',
      'pantry': '🥫',
      'frozen': '🧊',
      'spices': '🌶️',
      'other': '📦',
    };
    return icons[category] || '📦';
  };

  // Helper function to get item emoji
  const getItemEmoji = (name: string) => {
    const n = name.toLowerCase();
    if (n.includes('milk')) return '🥛';
    if (n.includes('egg')) return '🥚';
    if (n.includes('chicken')) return '🍗';
    if (n.includes('beef')) return '🥩';
    if (n.includes('apple')) return '🍎';
    if (n.includes('banana')) return '🍌';
    if (n.includes('bread')) return '🍞';
    if (n.includes('cheese')) return '🧀';
    return '📦';
  };

  // PantryItemCard component
  const PantryItemCard = ({ item }: { item: PantryItem }) => {
    const expDate = item.expiration_date || item.expiryDate;
    const daysUntilExpiration = daysUntilPantryDate(expDate);

    const expirationColor =
      daysUntilExpiration === null ? 'text-gray-500' :
      daysUntilExpiration <= 1 ? 'text-red-600' :
      daysUntilExpiration <= 7 ? 'text-orange-500' :
      'text-gray-600';

    return (
      <div className="bg-white rounded-xl p-4 shadow-sm flex items-center gap-4">
        <div className="w-14 h-14 bg-gradient-to-br from-emerald-100 to-teal-100 rounded-xl flex items-center justify-center text-3xl">
          {getItemEmoji(item.name)}
        </div>

        <div className="flex-1">
          <div className="font-bold text-gray-900">{item.name}</div>
          <div className="text-lg font-semibold text-[#047857]">
            {item.quantity} {item.unit}
          </div>
          {expDate && (
            <div className={`text-xs ${expirationColor} font-semibold`}>
              ⏰ {daysUntilExpiration !== null && daysUntilExpiration < 0 ? 'Date passed' :
                  daysUntilExpiration === 0 ? 'Date is today' :
                  daysUntilExpiration === 1 ? 'Date is tomorrow' :
                  daysUntilExpiration !== null ? `Date in ${daysUntilExpiration} days` : ''}
            </div>
          )}
        </div>

        <div className="flex gap-2">
          <button
            onClick={() => handleUpdateQuantity(item.id, -1)}
            className="w-9 h-9 border-2 border-gray-200 rounded-lg text-[#047857] font-bold hover:bg-gray-50"
          >
            −
          </button>
          <button
            onClick={() => handleEditItem(item)}
            className="w-9 h-9 border-2 border-gray-200 rounded-lg text-[#047857] hover:bg-gray-50"
            title="Edit item"
          >
            ✏️
          </button>
          <button
            onClick={() => handleDeleteItem(item.id)}
            className="w-9 h-9 border-2 border-gray-200 rounded-lg text-red-500 hover:bg-red-50"
            title="Delete item"
          >
            🗑️
          </button>
          <button
            onClick={() => handleUpdateQuantity(item.id, 1)}
            className="w-9 h-9 border-2 border-gray-200 rounded-lg text-[#047857] font-bold hover:bg-gray-50"
          >
            +
          </button>
        </div>
      </div>
    );
  };

  // Cleanup scanner on component unmount
  useEffect(() => {
    return () => {
      // Cleanup scanner when component unmounts
      const cleanup = async () => {
        try {
          const { BarcodeScanner } = await import('@capacitor-community/barcode-scanner');
          await BarcodeScanner.stopScan();
          document.body.classList.remove('scanner-active');
          document.querySelector('html')?.classList.remove('scanner-active');
          document.querySelector('.pantry-page')?.classList.remove('scanner-active');
        } catch {}
      };
      cleanup();
    };
  }, []);

  return (
    <div className="min-h-screen bg-gradient-to-b from-emerald-50 via-white to-emerald-50 pb-40 pantry-page">
      {/* Header */}
      <div className="bg-white border-b border-gray-200 px-6 py-4">
        <h1 className="text-2xl font-bold text-gray-900">My Pantry</h1>
        <p className="text-sm text-gray-600">Track what you have, reduce waste</p>
        {inventoryMode === "device" && <p className="mt-2 text-xs text-gray-700">Ingredient names sync to your account. Quantities, units, and dates are saved on this device until cloud inventory storage is available.</p>}
        <div role="status" className="text-xs mt-2 text-gray-600">{syncState === "saving" ? "Saving changes…" : syncState === "saved" ? "Changes saved" : syncState === "error" ? <><span className="text-red-700">Changes not fully saved.</span> <button type="button" className="underline font-semibold text-emerald-800" onClick={() => { lastQueued.current = null; setSaveRetry(value => value + 1); }}>Retry save</button></> : null}</div>
      </div>

      {/* Search Bar */}
      <div className="px-6 py-4">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-muted-foreground w-4 h-4" />
          <Input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search pantry items..."
            className="w-full px-4 py-3 pl-10 border-2 border-gray-200 focus-visible:border-[#047857] focus-visible:ring-[#047857] rounded-xl"
          />
        </div>
      </div>

      {/* NEW: Cook With What You Have Banner */}
      <div className="px-6 py-4">
        <div className="bg-gradient-to-br from-[#047857] to-[#10b981] rounded-2xl p-6 text-white shadow-lg">
          <h2 className="text-xl font-bold mb-2">🎯 Cook With What You Have</h2>
          <p className="text-sm text-white/90 mb-4">
            Find ingredient matches; check amounts before cooking.
          </p>
          <button
            onClick={() => navigate('/pantry-recipes')}
            className="w-full bg-white text-[#047857] py-3 rounded-xl font-semibold hover:bg-gray-50 transition-colors"
          >
            {catalogLoading ? "Finding recipes…" : `Show me ${recipesReady} matching recipes →`}
          </button>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-3 px-6 py-4">
        <div className="bg-white rounded-xl p-4 text-center shadow-sm">
          <div className="text-2xl font-bold text-[#047857]">{totalItems}</div>
          <div className="text-xs text-gray-600 font-semibold">In-stock items</div>
        </div>
        <div className="bg-white rounded-xl p-4 text-center shadow-sm">
          <div className="text-2xl font-bold text-[#047857]">{expiringSoon}</div>
          <div className="text-xs text-gray-600 font-semibold">Dates in 7 days</div>
        </div>
        <div className="bg-white rounded-xl p-4 text-center shadow-sm">
          <div className="text-2xl font-bold text-[#047857]">{recipesReady}</div>
          <div className="text-xs text-gray-600 font-semibold">Recipes Ready</div>
        </div>
      </div>

      {/* Category Filters */}
      <div className="px-6 py-4">
        <div className="flex gap-2 overflow-x-auto scrollbar-hide pb-2">
          <button
            onClick={() => setFilterCategory('all')}
            className={`px-4 py-2 rounded-full text-sm font-semibold whitespace-nowrap ${
              filterCategory === 'all'
                ? 'bg-[#047857] text-white'
                : 'bg-gray-100 text-gray-700'
            }`}
          >
            All
          </button>
          {PANTRY_CATEGORIES.map(cat => (
            <button
              key={cat.value}
              onClick={() => setFilterCategory(cat.value)}
              className={`px-4 py-2 rounded-full text-sm font-semibold whitespace-nowrap ${
                filterCategory === cat.value
                  ? 'bg-[#047857] text-white'
                  : 'bg-gray-100 text-gray-700'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>
      </div>

      {/* Add Item Dialog */}
      <Dialog open={isAddDialogOpen} onOpenChange={setIsAddDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Pantry Item</DialogTitle>
            <DialogDescription>
              {scannedBarcode 
                ? `Product scanned - Barcode: ${scannedBarcode}`
                : "Add an item to your pantry inventory"
              }
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {/* Scan Barcode Button */}
            <Button
              onClick={handleScanBarcode}
              disabled={lookingUpProduct}
              variant="outline"
              className="w-full"
            >
              <Camera className="w-4 h-4 mr-2" />
              Scan Barcode
            </Button>

            {scannedBarcode && (
              <div className="p-3 rounded-lg bg-primary/10 border border-primary/20">
                <div className="flex items-center gap-2 text-sm">
                  <Barcode className="w-4 h-4 text-primary" />
                  <span className="font-mono font-semibold">{scannedBarcode}</span>
                </div>
              </div>
            )}
                <div className="space-y-2">
                  <Label htmlFor="name">Item Name</Label>
                  <Input
                    id="name"
                    placeholder="e.g., Chicken breast"
                    value={newItem.name}
                    onChange={(e) => setNewItem(prev => ({ ...prev, name: e.target.value }))}
                  />
                </div>
                <div className="flex gap-3">
                  <div className="flex-1 space-y-2">
                    <Label htmlFor="quantity">Quantity</Label>
                    <Input
                      id="quantity"
                      type="number"
                      min="0"
                      step="0.1"
                      value={newItem.quantity}
                      onChange={(e) => setNewItem(prev => ({ ...prev, quantity: e.target.value }))}
                    />
                  </div>
                  <div className="flex-1 space-y-2">
                    <Label htmlFor="unit">Unit</Label>
                    <Input
                      id="unit"
                      placeholder="e.g., lbs, cups"
                      value={newItem.unit}
                      onChange={(e) => setNewItem(prev => ({ ...prev, unit: e.target.value }))}
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="category">Category</Label>
                  <Select
                    value={newItem.category}
                    onValueChange={(value) => setNewItem(prev => ({ ...prev, category: value as PantryCategory }))}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PANTRY_CATEGORIES.map(cat => (
                        <SelectItem key={cat.value} value={cat.value}>
                          {cat.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="expiration_date">Package date / reminder (optional)</Label>
                  <Input
                    id="expiration_date"
                    type="date"
                    value={newItem.expiration_date}
                    onChange={(e) => setNewItem(prev => ({ ...prev, expiration_date: e.target.value }))}
                  />
                  <p className="text-xs text-muted-foreground">
                    Optional: enter the package date you want to track.
                  </p>
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => {
                  setIsAddDialogOpen(false);
                  setNewItem({
                    name: "",
                    quantity: "1",
                    unit: "unit",
                    category: "other",
                    barcode: "",
                    expiration_date: "",
                  });
                }}>
                  Cancel
                </Button>
                <Button onClick={handleAddItem}>Add to Pantry</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

      {/* Edit Item Dialog */}
      <Dialog open={isEditDialogOpen} onOpenChange={setIsEditDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Pantry Item</DialogTitle>
            <DialogDescription>
              Update the item details
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="edit-name">Item Name</Label>
              <Input
                id="edit-name"
                placeholder="e.g., Chicken breast"
                value={newItem.name}
                onChange={(e) => setNewItem(prev => ({ ...prev, name: e.target.value }))}
              />
            </div>
            <div className="flex gap-3">
              <div className="flex-1 space-y-2">
                <Label htmlFor="edit-quantity">Quantity</Label>
                <Input
                  id="edit-quantity"
                  type="number"
                  min="0"
                  step="0.1"
                  value={newItem.quantity}
                  onChange={(e) => setNewItem(prev => ({ ...prev, quantity: e.target.value }))}
                />
              </div>
              <div className="flex-1 space-y-2">
                <Label htmlFor="edit-unit">Unit</Label>
                <Input
                  id="edit-unit"
                  placeholder="e.g., lbs, cups"
                  value={newItem.unit}
                  onChange={(e) => setNewItem(prev => ({ ...prev, unit: e.target.value }))}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-category">Category</Label>
              <Select
                value={newItem.category}
                onValueChange={(value) => setNewItem(prev => ({ ...prev, category: value as PantryCategory }))}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PANTRY_CATEGORIES.map(cat => (
                    <SelectItem key={cat.value} value={cat.value}>
                      {cat.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-expiration_date">Package date / reminder (optional)</Label>
              <Input
                id="edit-expiration_date"
                type="date"
                value={newItem.expiration_date}
                onChange={(e) => setNewItem(prev => ({ ...prev, expiration_date: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => {
              setIsEditDialogOpen(false);
              setEditingItem(null);
              setNewItem({
                name: "",
                quantity: "1",
                unit: "unit",
                category: "other",
                barcode: "",
                expiration_date: "",
              });
            }}>
              Cancel
            </Button>
            <Button onClick={handleUpdateItem}>Update Item</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Barcode Scanner */}
        <BarcodeScanner
          open={isScannerOpen}
          onOpenChange={setIsScannerOpen}
          onScan={(barcode) => {
            setIsScannerOpen(false);
            void handleBarcodeScan(barcode);
          }}
          onError={() => {
            setIsScannerOpen(false);
            setIsManualBarcodeOpen(true);
          }}
        />

        {/* Manual Barcode Entry */}
        <ManualBarcodeEntry
          open={isManualBarcodeOpen}
          onOpenChange={setIsManualBarcodeOpen}
          onSubmit={handleBarcodeScan}
        />

      {/* Pantry Items - Grouped by Category */}
      <div className="px-6">
        {loading ? (
          <LoadingScreen message="Loading your pantry..." />
        ) : filteredItems.length === 0 ? (
          <div className="bg-white rounded-xl p-8 text-center shadow-sm">
            <Package className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
            <p className="text-muted-foreground">
              {pantryItems.length === 0
                ? "Your pantry is empty. Add items to track your inventory!"
                : "No items match your search."}
            </p>
          </div>
        ) : (
          Object.entries(groupedItems).map(([category, items]) => {
            const categoryLabel = PANTRY_CATEGORIES.find(c => c.value === category)?.label || category;
            return (
              <div key={category} className="mb-6">
                <h3 className="text-sm font-bold text-gray-600 uppercase tracking-wide mb-3">
                  {getCategoryIcon(category)} {categoryLabel}
                </h3>
                <div className="space-y-3">
                  {items.map(item => (
                    <PantryItemCard key={item.id} item={item} />
                  ))}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Add Item Button - Fixed at bottom */}
      <button
        onClick={() => setIsAddDialogOpen(true)}
        disabled={loadedPantryOwner !== user?.id || loading}
        className="fixed bottom-32 right-6 w-14 h-14 bg-gradient-to-br from-[#047857] to-[#10b981] text-white rounded-full shadow-xl flex items-center justify-center text-2xl font-bold hover:scale-110 transition-transform z-40"
      >
        +
      </button>

      <BottomNav />

      {/* Scanner Back Button Overlay */}
      <div className="scanner-overlay hidden">
        <button
          onClick={handleCancelScan}
          className="scanner-back-button"
        >
          ✕ Cancel Scan
        </button>
      </div>
    </div>
  );
};

export default Pantry;
