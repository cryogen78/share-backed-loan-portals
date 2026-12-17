/* ============================================================
   08_delete_support.sql   (run in SSMS on LoanShareDB, once; safe to re-run)
   1) History may now also contain a 'DELETED' line (who deleted which unauthorized entry, and when).
   2) The portal login may delete rows from SecurityMaster (the portal only ever deletes rows with Status = 0).
   ============================================================ */
USE LoanShareDB;
GO
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_SecMastHist_Action' AND parent_object_id = OBJECT_ID(N'dbo.SecurityMasterHistory'))
    ALTER TABLE dbo.SecurityMasterHistory DROP CONSTRAINT CK_SecMastHist_Action;
GO
ALTER TABLE dbo.SecurityMasterHistory
    ADD CONSTRAINT CK_SecMastHist_Action CHECK (Action IN ('ADDED','EDITED','AUTHORIZED','MIGRATED','DELETED'));
GO
GRANT DELETE ON dbo.SecurityMaster TO portal_app;
GO
