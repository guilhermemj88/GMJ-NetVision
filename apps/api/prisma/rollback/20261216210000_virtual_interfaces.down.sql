-- Rollback destrutivo somente com backup e autorização específica.
DROP TABLE IF EXISTS "VirtualInterfaceBackfillJob";
DROP TABLE IF EXISTS "VirtualInterfaceHourly";
DROP TABLE IF EXISTS "VirtualInterfaceSample";
DROP TABLE IF EXISTS "VirtualInterfaceRevision";
DROP TABLE IF EXISTS "VirtualInterface";
