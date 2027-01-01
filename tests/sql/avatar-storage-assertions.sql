-- Simulate an unrelated permissive policy and demonstrate the restrictive guards still win.
INSERT INTO storage.buckets(id,name,public) VALUES ('other','other',false);
CREATE POLICY fixture_permissive ON storage.objects FOR ALL TO authenticated,anon USING (true) WITH CHECK (true);
DO $$ BEGIN ASSERT (SELECT public AND file_size_limit=5242880 AND allowed_mime_types=ARRAY['image/jpeg'] FROM storage.buckets WHERE id='avatars'), 'bucket limits/public delivery configuration'; END $$;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
INSERT INTO storage.objects(bucket_id,name) VALUES ('avatars','00000000-0000-0000-0000-000000000001/12345678-1234-1234-1234-123456789012.jpg');
INSERT INTO storage.objects(bucket_id,name) VALUES ('other','existing-other-path');
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM storage.objects WHERE bucket_id='avatars')=1;
  BEGIN INSERT INTO storage.objects(bucket_id,name) VALUES ('avatars','00000000-0000-0000-0000-000000000002/12345678-1234-1234-1234-123456789012.jpg'); RAISE EXCEPTION 'cross-account insert unexpectedly succeeded'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN INSERT INTO storage.objects(bucket_id,name) VALUES ('avatars','00000000-0000-0000-0000-000000000001/payload.svg'); RAISE EXCEPTION 'arbitrary path unexpectedly succeeded'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  UPDATE storage.objects SET name='00000000-0000-0000-0000-000000000001/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg' WHERE bucket_id='avatars'; ASSERT NOT FOUND, 'avatar update must be denied';
  UPDATE storage.objects SET name='updated-other-path' WHERE bucket_id='other'; ASSERT FOUND, 'other bucket policy unchanged';
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);
DO $$ BEGIN ASSERT (SELECT count(*) FROM storage.objects WHERE bucket_id='avatars')=0, 'other avatar listing denied'; DELETE FROM storage.objects WHERE bucket_id='avatars'; ASSERT NOT FOUND, 'other avatar delete denied'; END $$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',false);
SET ROLE anon;
DO $$ BEGIN ASSERT (SELECT count(*) FROM storage.objects WHERE bucket_id='avatars')=0, 'anonymous listing denied'; BEGIN INSERT INTO storage.objects(bucket_id,name) VALUES ('avatars','00000000-0000-0000-0000-000000000001/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg'); RAISE EXCEPTION 'anon insert unexpectedly succeeded'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; END $$;
RESET ROLE;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
DO $$ BEGIN DELETE FROM storage.objects WHERE bucket_id='avatars'; ASSERT FOUND, 'own avatar delete allowed'; END $$;
RESET ROLE;
DO $$ BEGIN RAISE NOTICE 'PASS: avatar storage owner isolation, canonical paths, immutable objects and bucket limits'; END $$;
