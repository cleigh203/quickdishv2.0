import { useState, useEffect, useRef } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Camera, Loader2 } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { AVATAR_ACCEPT, avatarObjectPath } from '@/lib/avatarSafety';
import { useAvatarSelection } from '@/hooks/useAvatarSelection';

interface EditProfileDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentDisplayName: string | null;
  currentAvatarUrl: string | null;
  onUpdate: () => void;
}

export function EditProfileDialog(props: EditProfileDialogProps) {
  const { user } = useAuth();
  return props.open && user ? <EditProfileForm key={user.id} {...props} owner={user.id} /> : null;
}
function EditProfileForm({
  open,
  onOpenChange,
  currentDisplayName,
  currentAvatarUrl,
  onUpdate, owner,
}: EditProfileDialogProps & { owner: string }) {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [displayName, setDisplayName] = useState(currentDisplayName || '');
  const { avatarFile, avatarPreview, isPreparing, selectAvatar } = useAvatarSelection();
  const active = useRef(false), busy = useRef(false);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const handleAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => { const file = e.target.files?.[0]; e.target.value = ''; void selectAvatar(file); };
  const handleSave = async () => {
    if (!active.current || busy.current || isPreparing) return;
    busy.current = true; setLoading(true);
    try {
      let avatarUrl = currentAvatarUrl;
      if (avatarFile) {
        const filePath = avatarObjectPath(owner);
        const { error } = await supabase.storage.from('avatars').upload(filePath, avatarFile, { contentType: 'image/jpeg', upsert: false });
        if (error) throw error;
        if (!active.current) return;
        avatarUrl = supabase.storage.from('avatars').getPublicUrl(filePath).data.publicUrl;
      }
      if (!active.current) return;
      const { data, error } = await supabase.from('profiles').update({ display_name: displayName.trim() || null, ...(avatarFile ? {avatar_url: avatarUrl} : {}) }).eq('id', owner).select('id').abortSignal(AbortSignal.timeout(15000)).maybeSingle();
      if (!active.current) return;
      if (error || data?.id !== owner) throw new Error('Profile update unconfirmed');
      toast({ title: 'Profile updated', description: 'Your profile has been updated successfully' });
      onUpdate(); onOpenChange(false);
    } catch {
      if (active.current) toast({ title: 'Profile not saved', description: 'Please try again.', variant: 'destructive' });
    } finally { busy.current = false; if (active.current) setLoading(false); }
  };
  const preview = avatarPreview ?? currentAvatarUrl;

  return (
    <Dialog open={open} onOpenChange={value => { if (!busy.current) onOpenChange(value); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit Profile</DialogTitle>
          <DialogDescription>Update your profile information</DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-4">
          {/* Avatar */}
          <div className="flex flex-col items-center gap-4">
            <div className="relative">
              <div className="w-32 h-32 rounded-full bg-muted flex items-center justify-center overflow-hidden">
                {preview ? (
                <img
                  src={preview}
                  alt="Avatar preview"
                  className="w-full h-full object-cover"
                  loading="eager"
                  fetchPriority="high"
                  decoding="sync"
                  crossOrigin="anonymous"
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    const target = e.target as HTMLImageElement;
                    if (!target.src.endsWith('/logo.png')) target.src = '/logo.png';
                  }}
                />
                ) : (
                  <Camera className="w-12 h-12 text-muted-foreground" />
                )}
              </div>
              <label
                htmlFor="avatar-edit"
                className="absolute bottom-0 right-0 bg-primary text-primary-foreground rounded-full p-2 cursor-pointer hover:bg-primary/90"
              >
                <Camera className="w-4 h-4" />
                <input
                  id="avatar-edit"
                  type="file"
                  accept={AVATAR_ACCEPT}
                  disabled={loading || isPreparing}
                  className="hidden"
                  onChange={handleAvatarChange}
                />
              </label>
            </div>
          </div>

          <p className="text-xs text-muted-foreground text-center">Profile pictures are publicly accessible. JPEG, PNG or WebP, up to 5 MB.</p>
          {/* Display Name */}
          <div className="space-y-2">
            <Label htmlFor="display-name-edit">Display Name</Label>
            <Input
              id="display-name-edit"
              placeholder="Enter your name"
              maxLength={50}
              disabled={loading}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </div>
        </div>

        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            className="flex-1"
            disabled={loading}
          >
            Cancel
          </Button>
          <Button onClick={handleSave} className="flex-1" disabled={loading || isPreparing}>
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Saving...
              </>
            ) : (
              'Save Changes'
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
