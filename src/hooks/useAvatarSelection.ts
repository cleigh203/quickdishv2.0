import { useEffect, useRef, useState } from 'react';
import { sanitizeAvatar } from '@/lib/avatarSafety';
import { useToast } from '@/hooks/use-toast';

export function useAvatarSelection() {
  const { toast } = useToast();
  const selectionRef = useRef<{ version: number; active: boolean; url: string | null }>({version: 0, active: false, url: null});
  const [selection, setSelection] = useState<{ blob: Blob; url: string } | null>(null);
  const [isPreparing, setPreparing] = useState(false);
  useEffect(() => {
    const state = selectionRef.current; state.active = true;
    return () => { state.active = false; state.version++; if (state.url) URL.revokeObjectURL(state.url); state.url = null; };
  }, []);
  const selectAvatar = async (file: File | undefined) => {
    if (!file) return;
    const state = selectionRef.current;
    if (!state.active) return;
    const version = ++state.version;
    if (state.url) URL.revokeObjectURL(state.url);
    state.url = null; setSelection(null); setPreparing(true);
    try {
      const blob = await sanitizeAvatar(file);
      if (!state.active || state.version !== version) return;
      const url = URL.createObjectURL(blob);
      state.url = url; setSelection({blob, url});
    } catch {
      if (state.active && state.version === version) toast({ title: 'Image could not be prepared', description: 'Choose a valid JPEG, PNG or WebP image up to 5 MB.', variant: 'destructive' });
    } finally { if (state.active && state.version === version) setPreparing(false); }
  };
  return { avatarFile: selection?.blob ?? null, avatarPreview: selection?.url ?? null, isPreparing, selectAvatar };
}
