/* ============================================================
   11_delete_audit_trigger.sql   (run in SSMS on LoanShareDB as a DBA; safe to re-run; run 08_delete_support.sql first)

   Problem: an entry removed directly in the database (for example a DELETE run in SSMS) left no trace, so the portal history
   showed it as "Entered" and never as deleted.
   1) A trigger now writes a 'DELETED' line to SecurityMasterHistory for ANY delete from SecurityMaster that does not come from the
      portal: it records the Windows / SQL login that ran it ("Direct database delete") and the date/time.
      Deletes made with the portal's Delete button already write their own line with the employee's User Code and name, so they are not logged twice.
   2) Optional one-off: record deletions that already happened silently (listed first, then inserted).
   ============================================================ */
USE LoanShareDB;
GO
IF OBJECT_ID(N'dbo.trg_SecurityMaster_RecordDirectDelete', N'TR') IS NOT NULL DROP TRIGGER dbo.trg_SecurityMaster_RecordDirectDelete;
GO
CREATE TRIGGER dbo.trg_SecurityMaster_RecordDirectDelete ON dbo.SecurityMaster AFTER DELETE AS
BEGIN
    SET NOCOUNT ON;
    -- The portal marks its own deletes (CONTEXT_INFO = 'PORTALDEL') and has already written a history line naming the employee.
    IF SUBSTRING(CONTEXT_INFO(), 1, 9) = 0x504F5254414C44454C RETURN;
    INSERT dbo.SecurityMasterHistory (BrCode, AcNo, Sancdt, SrNo, ShareCo, Action, ShareUnit, ShareAmt, ActionBy, ActionByName, ActionAt)
    SELECT d.BrCode, RTRIM(d.AcNo), d.Sancdt, d.SrNo, RTRIM(d.ShareCo), 'DELETED', d.ShareUnit, d.ShareAmt,
           LEFT(ORIGINAL_LOGIN(), 30), 'Direct database delete', GETDATE()
    FROM deleted d;
END;
GO

/* ---- 2) OPTIONAL, run once: entries that were deleted directly BEFORE this trigger existed ----
   An entry qualifies when its latest history line is not 'DELETED' and it no longer exists in SecurityMaster.
   Who and when are unknown for these, and the line says so (the time shown is when it is recorded now). */
SELECT L.BrCode, L.AcNo, L.SrNo, L.ShareCo, L.ShareUnit, L.ShareAmt, L.Action AS LastAction, L.ActionAt AS LastActionAt
FROM dbo.SecurityMasterHistory L
WHERE L.HistId = (SELECT MAX(H.HistId) FROM dbo.SecurityMasterHistory H WHERE H.BrCode = L.BrCode AND H.AcNo = L.AcNo AND H.SrNo = L.SrNo)
  AND L.Action <> 'DELETED'
  AND NOT EXISTS (SELECT 1 FROM dbo.SecurityMaster S WHERE S.BrCode = L.BrCode AND RTRIM(S.AcNo) = L.AcNo AND S.SrNo = L.SrNo);
GO
-- If the list above is exactly the entries you removed, run this to record them (remove the leading comment marks):
/*
INSERT dbo.SecurityMasterHistory (BrCode, AcNo, Sancdt, SrNo, ShareCo, Action, ShareUnit, ShareAmt, ActionBy, ActionByName, ActionAt)
SELECT L.BrCode, L.AcNo, L.Sancdt, L.SrNo, L.ShareCo, 'DELETED', L.ShareUnit, L.ShareAmt,
       'UNKNOWN', 'Removed directly in the database (recorded afterwards; who and when not known)', GETDATE()
FROM dbo.SecurityMasterHistory L
WHERE L.HistId = (SELECT MAX(H.HistId) FROM dbo.SecurityMasterHistory H WHERE H.BrCode = L.BrCode AND H.AcNo = L.AcNo AND H.SrNo = L.SrNo)
  AND L.Action <> 'DELETED'
  AND NOT EXISTS (SELECT 1 FROM dbo.SecurityMaster S WHERE S.BrCode = L.BrCode AND RTRIM(S.AcNo) = L.AcNo AND S.SrNo = L.SrNo);
*/
GO
