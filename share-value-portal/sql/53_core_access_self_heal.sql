/* ==========================================================================================================
   53_core_access_self_heal.sql      Run ONCE in SSMS as sysadmin, connected to 127.0.0.1,1433.   Safe to re-run.   Replaces running script 52 again and again.

   WHY 52 HAD TO BE RUN AGAIN:  the right of portal_app to read COREBANKDB lives INSIDE COREBANKDB. Whenever that database is restored / refreshed from a backup
   (or the login is re-created) the user is gone or no longer matches the login (an "orphaned user") and every portal query gives error 916 = "server error".
   Script 52 does not repair an orphaned user. This script:
     1) repairs the access right now (missing user, orphaned user, SELECT right on CoreBalance / CoreSanction / CoreAccount, ShareCompanyHistory.Event length);
     2) creates a SQL Server Agent job "Portal - keep core read access" that repeats the same repair at every SQL Agent start and every 5 minutes,
        so after a restore the portals work again by themselves within 5 minutes. Nothing for you to run.
   Only SELECT is ever granted, only on the three core tables. No password or login setting is changed.
   When everything is already fine the job changes NOTHING (it only reads metadata). The first run may widen ShareCompanyHistory.Event, which briefly locks that
   one small table: run this script the first time when no price upload is in progress.
   Needs SQL Server Agent (not in Express edition). If the Agent is missing the script still repairs once and tells you.
   ========================================================================================================== */
USE LoanShareDB;
GO
SET NOCOUNT ON;
DECLARE @cmd nvarchar(max) = N'
SET NOCOUNT ON;
DECLARE @app sysname = N''portal_app'', @syn sysname, @base nvarchar(1035), @db sysname, @sch sysname, @obj sysname, @sql nvarchar(max);
IF SUSER_ID(@app) IS NULL BEGIN PRINT ''Login portal_app does not exist on this server.''; RETURN; END
-- widen ShareCompanyHistory.Event (SYMBOL_CHANGED = 14 characters)
IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N''dbo.ShareCompanyHistory'') AND name = N''Event'' AND max_length < 20)
BEGIN
    IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N''CK_ShareCompanyHistory_Event'' AND parent_object_id = OBJECT_ID(N''dbo.ShareCompanyHistory''))
        EXEC (N''ALTER TABLE dbo.ShareCompanyHistory DROP CONSTRAINT CK_ShareCompanyHistory_Event;'');
    EXEC (N''ALTER TABLE dbo.ShareCompanyHistory ALTER COLUMN Event VARCHAR(20) NOT NULL;'');
    EXEC (N''ALTER TABLE dbo.ShareCompanyHistory ADD CONSTRAINT CK_ShareCompanyHistory_Event CHECK (Event IN (''''ADDED'''', ''''DELISTED'''', ''''RELISTED'''', ''''REMOVED'''', ''''RENAMED'''', ''''SYMBOL_CHANGED'''', ''''ISIN_SET''''));'');
END
-- read right on the core tables behind the synonyms
DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT name, base_object_name FROM sys.synonyms WHERE schema_id = SCHEMA_ID(N''dbo'') AND name IN (N''CoreBalance'', N''CoreSanction'', N''CoreAccount'');
OPEN c; FETCH NEXT FROM c INTO @syn, @base;
WHILE @@FETCH_STATUS = 0
BEGIN
    SET @db = PARSENAME(@base, 3); SET @sch = PARSENAME(@base, 2); SET @obj = PARSENAME(@base, 1);
    IF @db IS NOT NULL AND @db <> DB_NAME() AND DB_ID(@db) IS NOT NULL
    BEGIN TRY
        SET @sql = N''USE '' + QUOTENAME(@db) + N'';
            IF DATABASE_PRINCIPAL_ID(N'' + QUOTENAME(@app, '''''''') + N'') IS NULL CREATE USER '' + QUOTENAME(@app) + N'' FOR LOGIN '' + QUOTENAME(@app) + N'';
            ELSE IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'' + QUOTENAME(@app, '''''''') + N'' AND type = ''''S'''' AND sid <> SUSER_SID(N'' + QUOTENAME(@app, '''''''') + N''))
                ALTER USER '' + QUOTENAME(@app) + N'' WITH LOGIN = '' + QUOTENAME(@app) + N'';
            IF NOT EXISTS (SELECT 1 FROM sys.database_permissions p WHERE p.class = 1 AND p.major_id = OBJECT_ID(N'' + QUOTENAME(QUOTENAME(@sch) + N''.'' + QUOTENAME(@obj), '''''''') + N'') AND p.grantee_principal_id = DATABASE_PRINCIPAL_ID(N'' + QUOTENAME(@app, '''''''') + N'') AND p.type = ''''SL'''' AND p.state IN (''''G'''', ''''W''''))
                GRANT SELECT ON '' + QUOTENAME(@sch) + N''.'' + QUOTENAME(@obj) + N'' TO '' + QUOTENAME(@app) + N'';'';
        EXEC (@sql);
    END TRY
    BEGIN CATCH
        PRINT @syn + '': FAILED - '' + ERROR_MESSAGE();
    END CATCH
    FETCH NEXT FROM c INTO @syn, @base;
END
CLOSE c; DEALLOCATE c;
';
/* ---- 1) repair now ---- */
EXEC (@cmd);
PRINT 'Core read access repaired now.';

/* ---- 2) the Agent job that keeps it repaired ---- */
IF SERVERPROPERTY('EngineEdition') = 4 OR NOT EXISTS (SELECT 1 FROM msdb.sys.objects WHERE name = N'sysjobs')
    PRINT 'SQL Server Agent is not available (Express edition): the repair above was done once. Schedule  sqlcmd -S 127.0.0.1,1433 -d LoanShareDB -E -i 53_core_access_self_heal.sql  with Windows Task Scheduler (every 5 minutes) instead.';
ELSE
BEGIN TRY
    IF EXISTS (SELECT 1 FROM msdb.dbo.sysjobs WHERE name = N'Portal - keep core read access') EXEC msdb.dbo.sp_delete_job @job_name = N'Portal - keep core read access';
    EXEC msdb.dbo.sp_add_job        @job_name = N'Portal - keep core read access', @enabled = 1, @description = N'Re-creates / repairs the portal_app user and its SELECT right on the core banking tables after a restore of COREBANKDB (script 53).';
    EXEC msdb.dbo.sp_add_jobstep    @job_name = N'Portal - keep core read access', @step_name = N'repair', @subsystem = N'TSQL', @database_name = N'LoanShareDB', @command = @cmd, @on_fail_action = 1;
    EXEC msdb.dbo.sp_add_jobschedule @job_name = N'Portal - keep core read access', @name = N'every 5 minutes', @freq_type = 4, @freq_interval = 1, @freq_subday_type = 4, @freq_subday_interval = 5;
    EXEC msdb.dbo.sp_add_jobschedule @job_name = N'Portal - keep core read access', @name = N'at Agent start', @freq_type = 64;
    EXEC msdb.dbo.sp_add_jobserver  @job_name = N'Portal - keep core read access', @server_name = N'(local)';
    PRINT 'Agent job "Portal - keep core read access" created (every 5 minutes and at Agent start). Make sure the SQL Server Agent service is running and set to Automatic.';
END TRY
BEGIN CATCH
    PRINT 'The repair above was done, but the Agent job could not be created: ' + ERROR_MESSAGE();
END CATCH
GO
/* ---- proof: as portal_app each of the three tables must return a row count ---- */
BEGIN TRY
    EXECUTE AS LOGIN = 'portal_app';
    SELECT 'CoreBalance' AS CoreTable, COUNT(*) AS Rows_ FROM dbo.CoreBalance
    UNION ALL SELECT 'CoreSanction', COUNT(*) FROM dbo.CoreSanction
    UNION ALL SELECT 'CoreAccount', COUNT(*) FROM dbo.CoreAccount;
    REVERT;
END TRY
BEGIN CATCH
    IF SUSER_NAME() <> ORIGINAL_LOGIN() REVERT;
    SELECT 'STILL FAILING' AS Result, ERROR_NUMBER() AS ErrNo, ERROR_MESSAGE() AS ErrMsg;
END CATCH
GO
