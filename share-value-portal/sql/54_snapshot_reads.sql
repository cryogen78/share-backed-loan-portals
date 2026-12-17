/* ==========================================================================================================
   54_snapshot_reads.sql        Run ONCE in SSMS as sysadmin, connected to 127.0.0.1,1433.   Safe to re-run.   Best run outside working hours (a few seconds).
   Turns ON  READ_COMMITTED_SNAPSHOT  for LoanShareDB (the portals' own database, never the core database).
   WHY: without it, the daily price upload (one big transaction) makes every list / report of the portals WAIT until it commits. With it, readers keep reading the last
        committed values and writers never block readers. No portal code changes: the maker / checker and edit code already takes explicit UPDLOCK / applock where it must.
   WHAT HAPPENS: idle pooled connections of the portals are dropped and re-opened by the portals by themselves. If any session has an OPEN TRANSACTION in LoanShareDB the script
        STOPS and changes nothing (so no user's work is rolled back) - run it again a minute later.
   ========================================================================================================== */
USE master;
GO
SET NOCOUNT ON;
IF DB_ID(N'LoanShareDB') IS NULL
    RAISERROR('Database LoanShareDB does not exist on this server (connected to the wrong server?). Nothing was changed.', 16, 1);
ELSE IF EXISTS (SELECT 1 FROM sys.databases WHERE name = N'LoanShareDB' AND is_read_committed_snapshot_on = 1)
    PRINT 'READ_COMMITTED_SNAPSHOT is already ON for LoanShareDB. Nothing to do.';
ELSE IF EXISTS (SELECT 1 FROM sys.dm_exec_sessions WHERE database_id = DB_ID(N'LoanShareDB') AND open_transaction_count > 0 AND session_id <> @@SPID)
BEGIN
    SELECT session_id, login_name, host_name, program_name, open_transaction_count, last_request_start_time FROM sys.dm_exec_sessions WHERE database_id = DB_ID(N'LoanShareDB') AND open_transaction_count > 0 AND session_id <> @@SPID;
    RAISERROR('Some sessions have an open transaction in LoanShareDB (listed above: probably an upload or a save in progress). NOTHING was changed - run this script again in a minute.', 16, 1);
END
ELSE
BEGIN
    ALTER DATABASE LoanShareDB SET READ_COMMITTED_SNAPSHOT ON WITH ROLLBACK IMMEDIATE;
    PRINT 'READ_COMMITTED_SNAPSHOT is now ON for LoanShareDB.';
END
SELECT name, is_read_committed_snapshot_on FROM sys.databases WHERE name = N'LoanShareDB';
GO
