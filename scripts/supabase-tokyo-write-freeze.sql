-- Post-cutover rollback safeguard.
-- Preserve reads and service-role/postgres access, but prevent stale clients
-- from writing application data to the disconnected Tokyo source.

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
ON ALL TABLES IN SCHEMA public
FROM anon, authenticated;

REVOKE USAGE, UPDATE
ON ALL SEQUENCES IN SCHEMA public
FROM anon, authenticated;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.role_table_grants
    WHERE table_schema = 'public'
      AND grantee IN ('anon', 'authenticated')
      AND privilege_type IN (
        'INSERT',
        'UPDATE',
        'DELETE',
        'TRUNCATE',
        'REFERENCES',
        'TRIGGER'
      )
  ) THEN
    RAISE EXCEPTION 'Tokyo public-table write privileges remain';
  END IF;
END
$$;
