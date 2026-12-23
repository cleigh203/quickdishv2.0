import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { deduplicateShoppingList } from '@/utils/shoppingListUtils';

interface ShoppingItem {
  id: number;
  item: string;
  amount?: string;
  checked: boolean;
  recipes?: string[];
}

const CACHE_DURATION = 60 * 1000; // 60 seconds
const QUERY_TIMEOUT = 30000; // 30 seconds
const SAVE_DEBOUNCE = 1000; // 1 second debounce
const MAX_RETRIES = 3;
const RETRY_BASE_DELAY = 2000;

interface ShoppingListCache {
  items: ShoppingItem[];
  listId: string | null;
  timestamp: number;
  updatedAt: string | null;
  owner: string;
}

// Store the database revision observed with the current list. Never write over a newer revision.
export const shoppingRevision = (previous: string | null, now = Date.now()): string => {
  const last = previous ? Date.parse(previous) : NaN;
  return new Date(Math.max(now, Number.isFinite(last) ? last + 1 : now)).toISOString();
};
const shoppingConflict = () => new Error('shopping-list-conflict');

export const useShoppingList = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const [shoppingList, setShoppingListState] = useState<ShoppingItem[]>([]);
  const visibleItemsRef = useRef<ShoppingItem[]>([]);
  const visibleOwnerRef = useRef(user?.id);
  const setShoppingList = useCallback((items: ShoppingItem[]) => { visibleItemsRef.current = items; visibleOwnerRef.current = activeUserRef.current; setShoppingListState(items); }, []);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [listId, setListId] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  
  // Debounce timer ref
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const pendingUpdateRef = useRef<ShoppingItem[] | null>(null);
  const cacheRef = useRef<ShoppingListCache | null>(null);
  const fetchInProgressRef = useRef(false);
  const isSavingRef = useRef(false); // Prevent overlapping saves
  const activeUserRef = useRef(user?.id);
  activeUserRef.current = user?.id;
  const refreshRequiredRef = useRef(false);
  const exclusiveSaveRef = useRef(false);
  const scopeRef = useRef({ owner: user?.id });
  if (scopeRef.current.owner !== user?.id) scopeRef.current = { owner: user?.id };

  // Retry logic with exponential backoff
  const retryWithBackoff = async <T,>(
    operation: () => Promise<T>,
    retries = MAX_RETRIES
  ): Promise<T> => {
    for (let attempt = 0; attempt < retries; attempt++) {
      try {
        return await operation();
      } catch (error: any) {
        const isLastAttempt = attempt === retries - 1;
        const isTimeout = error?.message?.includes('timeout') || error?.code === '57014';
        
        if (isLastAttempt || !isTimeout) {
          throw error;
        }
        
        const delay = RETRY_BASE_DELAY * Math.pow(2, attempt);
        console.log(`Retry attempt ${attempt + 1}/${retries} after ${delay}ms`);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
    throw new Error('Max retries exceeded');
  };

  // Load from localStorage for guests
  const loadFromLocalStorage = () => {
    try {
      const saved = localStorage.getItem('shoppingList');
      const items: ShoppingItem[] = saved ? JSON.parse(saved) : [];
      setShoppingList(items);
    } catch (error) {
      console.error('Failed to load from localStorage:', error);
      setShoppingList([]);
    }
  };

  // Fetch shopping list from Supabase
  const fetchShoppingList = async () => {
    if (!user) return;
    const scope = scopeRef.current;

    if (fetchInProgressRef.current || pendingUpdateRef.current || isSavingRef.current) return;

    const now = Date.now();
    if (!refreshRequiredRef.current && cacheRef.current?.owner === user.id && (now - cacheRef.current.timestamp) < CACHE_DURATION) {
      setShoppingList(cacheRef.current.items);
      setListId(cacheRef.current.listId);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      fetchInProgressRef.current = true;
      
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), QUERY_TIMEOUT);
      
      const fetchOperation = async () => {
        const { data: lists, error: fetchError } = await supabase
          .from('shopping_lists')
          .select('id, items, updated_at')
          .eq('user_id', user.id)
          .order('created_at', { ascending: false })
          .limit(1)
          .abortSignal(controller.signal);

        if (fetchError) throw fetchError;
        return lists;
      };

      const lists = await retryWithBackoff(fetchOperation);
      clearTimeout(timeoutId);
      if (scopeRef.current !== scope || activeUserRef.current !== user.id) return;

      if (!lists || lists.length === 0) {
        const { data: newList, error: createError } = await supabase
          .from('shopping_lists')
          .insert({
            user_id: user.id,
            items: [] as any
          })
          .select('id, items, updated_at')
          .single();

        if (createError) throw createError;
        if (scopeRef.current !== scope || activeUserRef.current !== user.id) return;
        
        console.log('✨ Created new shopping list');
        setListId(newList.id);
        setShoppingList([]);
        setSyncError(null);
        
        cacheRef.current = {
          items: [],
          listId: newList.id,
          timestamp: now,
          updatedAt: newList.updated_at ?? null,
          owner: user.id,
        };
        refreshRequiredRef.current = false;
      } else {
        setListId(lists[0].id);
        const items = lists[0].items;
        let itemsArray = Array.isArray(items) ? items as unknown as ShoppingItem[] : [];
        
        // Apply deduplication when loading from database
        itemsArray = deduplicateShoppingList(itemsArray);
        
        console.log('📥 Loaded shopping list from DB');
        setShoppingList(itemsArray);
        setSyncError(null);
        
        cacheRef.current = {
          items: itemsArray,
          listId: lists[0].id,
          timestamp: now,
          updatedAt: lists[0].updated_at ?? null,
          owner: user.id,
        };
        refreshRequiredRef.current = false;
      }
    } catch (err: any) {
      if (scopeRef.current !== scope || activeUserRef.current !== user.id) return;
      refreshRequiredRef.current = true;
      console.error('Error fetching shopping list:', err);
      
      const isTimeout = err?.code === '57014' || err?.message?.includes('timeout') || err?.name === 'AbortError';
      
      if (cacheRef.current) {
        console.log('📦 Using cached data');
        setShoppingList(cacheRef.current.items);
        setListId(cacheRef.current.listId);
        setSyncError(isTimeout ? 'timeout' : 'error');
        
        toast({
          title: "Using offline data",
          description: isTimeout 
            ? "Connection slow. Working offline." 
            : "Connection issue. Working offline.",
          variant: "default",
        });
      } else {
        // Set empty list so user can still add items
        setShoppingList([]);
        setListId(null);
        setSyncError('no-cache');
        
        toast({
          title: "Connection issue",
          description: isTimeout 
            ? "Taking too long to connect. Refresh before editing your account list."
            : "Couldn't connect. Refresh before editing your account list.",
          variant: "default",
        });
      }
    } finally {
      if (scopeRef.current === scope && activeUserRef.current === user.id) {
        fetchInProgressRef.current = false;
        setLoading(false);
      }
    }
  };

  // Save the exact revision that the user edited, protecting changes on other devices.
  const debouncedSave = useCallback(async (items: ShoppingItem[]) => {
    if (!user) return;
    const scope = scopeRef.current;
    if (!listId || refreshRequiredRef.current || cacheRef.current?.owner !== user.id || cacheRef.current.listId !== listId) {
      setSyncError('no-cache');
      toast({ title: "Not synced", description: "Reconnect and refresh before adding items to your account list.", variant: "destructive" });
      return;
    }

    // Clear existing debounce timer
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    // Store pending update
    pendingUpdateRef.current = items;

    // Debounce the actual save
    const flush = async () => {
      if (scopeRef.current !== scope || activeUserRef.current !== user.id || !pendingUpdateRef.current || refreshRequiredRef.current) return;
      if (isSavingRef.current) {
        // A save is already running; leave the pending update queued.
        debounceTimerRef.current = setTimeout(flush, SAVE_DEBOUNCE);
        return;
      }

      const itemsToSave = pendingUpdateRef.current;
      pendingUpdateRef.current = null;

      setSaving(true);
      isSavingRef.current = true;
      
      try {
        // Apply deduplication before saving
        const deduplicatedItems = deduplicateShoppingList(itemsToSave);
        
        const base = cacheRef.current;
        if (!base || base.owner !== user.id || base.listId !== listId) throw shoppingConflict();
        const revision = shoppingRevision(base.updatedAt);
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), QUERY_TIMEOUT);
        let savedRevision: string | null = null;
        try {
          let update = supabase.from('shopping_lists')
            .update({ items: deduplicatedItems as any, updated_at: revision })
            .eq('id', listId).eq('user_id', user.id);
          update = base.updatedAt == null ? update.is('updated_at', null) : update.eq('updated_at', base.updatedAt);
          const { data: saved, error } = await update.select('id, updated_at').abortSignal(controller.signal).maybeSingle();
          if (error) throw error;
          if (!saved || saved.id !== listId) throw shoppingConflict();
          savedRevision = saved.updated_at ?? null;
        } finally { clearTimeout(timeoutId); }
        if (scopeRef.current !== scope || activeUserRef.current !== user.id) return;
        console.log('✅ Shopping list saved successfully');
        setSyncError(null);
        
        // Update cache
        if (cacheRef.current) {
          cacheRef.current.items = deduplicatedItems;
          cacheRef.current.timestamp = Date.now();
          cacheRef.current.updatedAt = savedRevision;
        }
      } catch (err: any) {
        if (scopeRef.current !== scope || activeUserRef.current !== user.id) return;
        const conflict = err?.message === 'shopping-list-conflict';
        const isTimeout = err?.code === '57014' || err?.message?.includes('timeout') || err?.name === 'AbortError';
        refreshRequiredRef.current = true;
        pendingUpdateRef.current = null;
        if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
        setSyncError(conflict ? 'conflict' : isTimeout ? 'timeout' : 'error');
        if (cacheRef.current) setShoppingList(cacheRef.current.items);
        toast({ title: conflict ? 'Shopping list changed on another device' : "Couldn't confirm shopping changes", description: 'Your unsaved edits were not applied. Force Sync to load the latest list, then reapply your changes.', variant: 'destructive' });
      } finally {
        if (scopeRef.current === scope && activeUserRef.current === user.id) { isSavingRef.current = false; setSaving(false); }
      }
    };
    debounceTimerRef.current = setTimeout(flush, SAVE_DEBOUNCE);
  }, [user, listId, toast]);

  // Initialize
  useEffect(() => {
    cacheRef.current = null;
    pendingUpdateRef.current = null;
    fetchInProgressRef.current = false;
    isSavingRef.current = false;
    refreshRequiredRef.current = false;
    exclusiveSaveRef.current = false;
    setSaving(false);
    setShoppingList([]);
    setListId(null);
    setSyncError(null);
    if (user) {
      const scope = scopeRef.current;
      setLoading(true);
      fetchShoppingList();
      
      // Set up realtime subscription - simplified
      const channel = supabase
        .channel('shopping-list-changes-' + user.id + '-' + Math.random().toString(36).slice(2))
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'shopping_lists',
            filter: `user_id=eq.${user.id}`
          },
          (payload) => {
            console.log('📡 Shopping list changed remotely');
            
            const base = cacheRef.current;
            const remote = payload.new as { id?: string; items?: ShoppingItem[]; updated_at?: string };
            if (scopeRef.current !== scope || refreshRequiredRef.current || isSavingRef.current || pendingUpdateRef.current || fetchInProgressRef.current || !base || base.owner !== user.id || !remote || remote.id !== base.listId || !Array.isArray(remote.items)) return;
            if (base.updatedAt && (!remote.updated_at || Date.parse(remote.updated_at) < Date.parse(base.updatedAt) || remote.updated_at === base.updatedAt)) return;
            const items = deduplicateShoppingList(remote.items);
            setShoppingList(items);
            cacheRef.current = { ...base, items, updatedAt: remote.updated_at ?? null, timestamp: Date.now() };
          }
        )
        .subscribe();

      return () => {
        supabase.removeChannel(channel);
        if (debounceTimerRef.current) {
          clearTimeout(debounceTimerRef.current);
        }
      };
    } else {
      loadFromLocalStorage();
      setLoading(false);
    }
  }, [user?.id]);

  // Keep side effects out of React's state updater (which may run more than once).
  const updateShoppingList = useCallback((updater: (prev: ShoppingItem[]) => ShoppingItem[]) => {
    if (user && (exclusiveSaveRef.current || refreshRequiredRef.current || !listId || cacheRef.current?.owner !== user.id || cacheRef.current.listId !== listId)) {
      toast({ title: 'Refresh your shopping list first', description: 'Force Sync before making more changes.', variant: 'destructive' });
      return;
    }
    const newList = updater(visibleItemsRef.current);
    setShoppingList(newList);
    if (user) debouncedSave(newList);
    else {
      try { localStorage.setItem('shoppingList', JSON.stringify(newList)); }
      catch { toast({ title: 'List could not be saved locally', variant: 'destructive' }); }
    }
  }, [user, listId, debouncedSave, setShoppingList, toast]);

  // Add items to shopping list
  const addItems = useCallback((newItems: Omit<ShoppingItem, 'id' | 'checked'>[]) => {
    updateShoppingList(prev => {
      const maxId = prev.length > 0 ? Math.max(...prev.map(i => i.id)) : 0;
      const itemsWithIds = newItems.map((item, index) => ({
        ...item,
        id: maxId + index + 1,
        checked: false,
      }));
      const combined = [...prev, ...itemsWithIds];
      const deduplicated = deduplicateShoppingList(combined);
      return deduplicated;
    });
  }, [updateShoppingList]);

  // Add planned groceries without replacing unrelated or completed grocery entries.
  const appendItems = useCallback(async (newItems: Omit<ShoppingItem, 'id' | 'checked'>[]): Promise<boolean> => {
    if (!user || !listId || refreshRequiredRef.current || fetchInProgressRef.current || isSavingRef.current || pendingUpdateRef.current) {
      toast({ title: 'Shopping list not ready', description: 'Allow your list to finish syncing, then try again.', variant: 'destructive' });
      return false;
    }
    const incoming = newItems.filter(item => typeof item.item === 'string' && item.item.trim());
    if (!incoming.length) return false;
    const owner = user.id;
    const scope = scopeRef.current;
    const targetListId = listId;
    const normalize = (name: string) => name.trim().toLowerCase();
    isSavingRef.current = true;
    exclusiveSaveRef.current = true;
    setSaving(true);
    try {
      const { data, error } = await supabase.from('shopping_lists')
        .select('items, updated_at').eq('id', targetListId).eq('user_id', owner).single();
      if (error) throw error;
      if (scopeRef.current !== scope || activeUserRef.current !== owner) return false;
      if (!data || !Array.isArray(data.items)) throw new Error('Cannot read the existing shopping list');
      const existing = data.items as unknown as ShoppingItem[];
      if (existing.some(item => !item || typeof item.item !== 'string' || !Number.isFinite(item.id))) {
        throw new Error('Existing items could not be read safely');
      }
      const matchingNames = new Set(incoming.map(item => normalize(item.item)));
      const maxId = existing.reduce((max, item) => Math.max(max, item.id), 0);
      const merged = deduplicateShoppingList([
        ...existing.filter(item => !item.checked || !matchingNames.has(normalize(item.item))),
        ...incoming.map((item, index) => ({ ...item, item: item.item.trim(), id: maxId + index + 1, checked: false })),
      ]);
      // Refuse to overwrite a newer list saved by another session between read and write.
      let update = supabase.from('shopping_lists')
        .update({ items: merged as any, updated_at: shoppingRevision(data.updated_at ?? null) })
        .eq('id', targetListId).eq('user_id', owner);
      update = data.updated_at == null ? update.is('updated_at', null) : update.eq('updated_at', data.updated_at);
      const { data: saved, error: saveError } = await update.select('id, updated_at').maybeSingle();
      if (saveError || saved?.id !== targetListId) throw saveError || shoppingConflict();
      if (scopeRef.current !== scope || activeUserRef.current !== owner) return false;
      setShoppingList(merged);
      setSyncError(null);
      cacheRef.current = { items: merged, listId: targetListId, timestamp: Date.now(), updatedAt: saved.updated_at ?? null, owner };
      return true;
    } catch (err) {
      if (scopeRef.current === scope && activeUserRef.current === owner) {
        refreshRequiredRef.current = true;
        setSyncError(err instanceof Error && err.message === 'shopping-list-conflict' ? 'conflict' : 'error');
        toast({ title: 'Groceries not added', description: 'Refresh the shopping list and try again. Your existing list was not intentionally replaced.', variant: 'destructive' });
      }
      return false;
    } finally {
      if (scopeRef.current === scope && activeUserRef.current === owner) { isSavingRef.current = false; exclusiveSaveRef.current = false; setSaving(false); }
    }
  }, [user, listId, toast]);

  // Toggle item checked status
  const toggleItem = useCallback((id: number) => {
    updateShoppingList(prev =>
      prev.map(item =>
        item.id === id ? { ...item, checked: !item.checked } : item
      )
    );
  }, [updateShoppingList]);

  // Remove item
  const removeItem = useCallback((id: number) => {
    updateShoppingList(prev => prev.filter(item => item.id !== id));
  }, [updateShoppingList]);

  // Clear completed items
  const clearCompleted = useCallback(() => {
    updateShoppingList(prev => prev.filter(item => !item.checked));
  }, [updateShoppingList]);

  // Clear all items
  const clearAll = useCallback(() => {
    updateShoppingList(() => []);
  }, [updateShoppingList]);

  // Set shopping list directly
  const setList = useCallback((newList: ShoppingItem[]) => {
    updateShoppingList(() => newList);
  }, [updateShoppingList]);

  // Explicit replacement is also conditional and reports a confirmed save.
  const replaceList = useCallback(async (newList: ShoppingItem[]) => {
    if (!user) { setList(newList); return; }
    const base = cacheRef.current;
    if (!listId || !base || base.owner !== user.id || base.listId !== listId || refreshRequiredRef.current || isSavingRef.current || pendingUpdateRef.current || fetchInProgressRef.current) {
      toast({ title: 'Shopping list not ready', description: 'Wait for syncing or Force Sync, then try again.', variant: 'destructive' });
      return;
    }
    const scope = scopeRef.current;
    isSavingRef.current = true;
    exclusiveSaveRef.current = true;
    setSaving(true);
    try {
      const items = deduplicateShoppingList(newList);
      let update = supabase.from('shopping_lists').update({ items: items as any, updated_at: shoppingRevision(base.updatedAt) }).eq('id', listId).eq('user_id', user.id);
      update = base.updatedAt == null ? update.is('updated_at', null) : update.eq('updated_at', base.updatedAt);
      const { data: saved, error } = await update.select('id, updated_at').maybeSingle();
      if (error) throw error;
      if (!saved || saved.id !== listId) throw shoppingConflict();
      if (scopeRef.current !== scope) return;
      cacheRef.current = { ...base, items, updatedAt: saved.updated_at ?? null, timestamp: Date.now() };
      setShoppingList(items);
      setSyncError(null);
    } catch (error) {
      if (scopeRef.current !== scope) return;
      refreshRequiredRef.current = true;
      setSyncError(error instanceof Error && error.message === 'shopping-list-conflict' ? 'conflict' : 'error');
      toast({ title: 'Replacement could not be confirmed', description: 'Force Sync before trying again.', variant: 'destructive' });
    } finally {
      if (scopeRef.current === scope) { isSavingRef.current = false; exclusiveSaveRef.current = false; setSaving(false); }
    }
  }, [user, listId, toast, setList, setShoppingList]);

  // Force sync
  const forceSync = useCallback(async () => {
    if (pendingUpdateRef.current || isSavingRef.current) {
      toast({ title: 'Saving changes', description: 'Wait for your edits to finish syncing before refreshing.' });
      return;
    }
    cacheRef.current = null;
    await fetchShoppingList();
  }, [fetchShoppingList, toast]);

  return {
    shoppingList: visibleOwnerRef.current === user?.id ? shoppingList : [],
    loading: loading || visibleOwnerRef.current !== user?.id,
    saving,
    syncError,
    addItems,
    appendItems,
    toggleItem,
    removeItem,
    clearCompleted,
    clearAll,
    setList,
    replaceList,
    refetch: fetchShoppingList,
    forceSync,
  };
};
