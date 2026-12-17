/* ============================================================
   07_core_banking_link.sql   (run in SSMS on LoanShareDB, once)
   The core banking tables CoreAccount (account master) and CoreSanction (sanction limits) are read through SYNONYMS to COREBANKDB (script 00_setup_LoanShareDB_and_core_link).
   The SELECT right is given in COREBANKDB by script 00_setup_LoanShareDB_and_core_link (read only).  A column-level GRANT on a synonym is impossible (error 15151), so none is attempted here.
   (An older copy of this file also held one-off test code - a DELETE of 3 SecurityMaster rows, DBCC OPENTRAN, COMMIT - that was removed: it must not be run.)
   ============================================================ */
USE LoanShareDB;
GO
-- each core name must be a SYNONYM (type SN) pointing to COREBANKDB, and must answer
SELECT s.name AS Synonym, s.base_object_name AS PointsTo FROM sys.synonyms s WHERE s.name IN (N'CoreBalance', N'CoreSanction', N'CoreAccount');
SELECT COUNT_BIG(*) AS CoreAccount_rows FROM dbo.CoreAccount WITH (NOLOCK);
SELECT COUNT_BIG(*) AS CoreSanction_rows FROM dbo.CoreSanction WITH (NOLOCK);
GO
/* Check as the portal login (expect 1 row for Br 2 / Prd 028 / account 00001):
-- EXECUTE AS USER = 'portal_app';
-- SELECT LBrCode, PrdAcctId, CustNo, LongName FROM dbo.CoreAccount WHERE LBrCode = 2 AND PrdAcctId = '028     000000000000000100000000';
-- REVERT; */
-- Entries whose AcNo does not match CoreAccount.PrdAcctId (nothing is deleted here):
SELECT S.BrCode, S.AcNo, S.SrNo, S.ShareCo, S.MakerName, S.MakerDate, S.Status
FROM dbo.SecurityMaster S
WHERE NOT EXISTS (SELECT 1 FROM dbo.CoreAccount d WHERE d.LBrCode = S.BrCode AND d.PrdAcctId = S.AcNo);
GO
