-- Restrict avatar uploads without modifying/deleting existing objects or making public avatar URLs private.
BEGIN;
UPDATE storage.buckets SET file_size_limit = 5242880, allowed_mime_types = ARRAY['image/jpeg']::text[] WHERE id = 'avatars';
DROP POLICY IF EXISTS "Avatar images are publicly accessible" ON storage.objects;
DROP POLICY IF EXISTS "Users can upload their own avatar" ON storage.objects;
DROP POLICY IF EXISTS "Users can update their own avatar" ON storage.objects;
DROP POLICY IF EXISTS "Users can delete their own avatar" ON storage.objects;
CREATE POLICY "Avatar owners may list metadata" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'avatars' AND split_part(name,'/',1) = auth.uid()::text);
CREATE POLICY "Avatar owners may insert images" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'avatars' AND name ~ ('^' || auth.uid()::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$'));
CREATE POLICY "Avatar owners may delete images" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'avatars' AND split_part(name,'/',1) = auth.uid()::text);
-- Restrictive policies protect this bucket even if another permissive storage policy exists.
CREATE POLICY "Avatar metadata tenant guard" ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated, anon
  USING (bucket_id <> 'avatars' OR split_part(name,'/',1) = auth.uid()::text);
CREATE POLICY "Avatar insert tenant and path guard" ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated, anon
  WITH CHECK (bucket_id <> 'avatars' OR name ~ ('^' || auth.uid()::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$'));
CREATE POLICY "Avatar objects cannot be overwritten" ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated, anon
  USING (bucket_id <> 'avatars') WITH CHECK (bucket_id <> 'avatars');
CREATE POLICY "Avatar delete tenant guard" ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated, anon
  USING (bucket_id <> 'avatars' OR split_part(name,'/',1) = auth.uid()::text);
COMMIT;
