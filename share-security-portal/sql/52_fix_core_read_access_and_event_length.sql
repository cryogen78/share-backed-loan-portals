/* ==========================================================================================================
   52_fix_core_read_access_and_event_length.sql     Run ONCE in SSMS as sysadmin, connected to 127.0.0.1,1433.  Safe to re-run.
   Fixes the two errors in the portal logs:
   A) "The server principal portal_app is not able to access the database COREBANKDB"   (error 916)
        portal_app has no database user in the core banking database, so the synonyms CoreBalance / CoreSanction / CoreAccount cannot be read.
        This adds the database user portal_app in that database and gives it SELECT (read only) on those three tables. Nothing else in it is touched.
   B) "String or binary data would be truncated in table ShareCompanyHistory, column Event. Truncated value: SYMBOL_CHANG"
        Event is VARCHAR(12) but the event name SYMBOL_CHANGED has 14 characters. The column is widened to VARCHAR(20) and the check
        constraint is put back with the same list of allowed events. Existing rows are not changed.
   No login, password, or login setting is changed.
   ========================================================================================================== */
USE LoanShareDB;
GO
/* ---------- B) widen ShareCompanyHistory.Event ---------- */
IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.ShareCompanyHistory') AND name = N'Event' AND max_length < 20)
BEGIN
    IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_ShareCompanyHistory_Event' AND parent_object_id = OBJECT_ID(N'dbo.ShareCompanyHistory'))
        EXEC (N'ALTER TABLE dbo.ShareCompanyHistory DROP CONSTRAINT CK_ShareCompanyHistory_Event;');
    EXEC (N'ALTER TABLE dbo.ShareCompanyHistory ALTER COLUMN Event VARCHAR(20) NOT NULL;');
    EXEC (N'ALTER TABLE dbo.ShareCompanyHistory ADD CONSTRAINT CK_ShareCompanyHistory_Event
            CHECK (Event IN (''ADDED'', ''DELISTED'', ''RELISTED'', ''REMOVED'', ''RENAMED'', ''SYMBOL_CHANGED'', ''ISIN_SET''));');
    PRINT 'ShareCompanyHistory.Event widened to VARCHAR(20).';
END
ELSE PRINT 'ShareCompanyHistory.Event is already wide enough (or the table is missing).';
GO
/* ---------- A) read-only access for portal_app to the core tables behind the synonyms ---------- */
DECLARE @app sysname = N'portal_app';
DECLARE @syn sysname, @base nvarchar(1035), @db sysname, @sch sysname, @obj sysname, @sql nvarchar(max);
IF SUSER_ID(@app) IS NULL RAISERROR('There is no login %s on this server.', 16, 1, @app);
ELSE
BEGIN
    DECLARE c CURSOR LOCAL FAST_FORWARD FOR
        SELECT name, base_object_name FROM sys.synonyms WHERE schema_id = SCHEMA_ID(N'dbo') AND name IN (N'CoreBalance', N'CoreSanction', N'CoreAccount');
    OPEN c; FETCH NEXT FROM c INTO @syn, @base;
    WHILE @@FETCH_STATUS = 0
    BEGIN
        SET @db = PARSENAME(@base, 3); SET @sch = PARSENAME(@base, 2); SET @obj = PARSENAME(@base, 1);
        IF @db IS NULL OR @db = DB_NAME() PRINT @syn + ': points to this same database, nothing to grant.';
        ELSE
        BEGIN TRY
            SET @sql = N'USE ' + QUOTENAME(@db) + N'; IF DATABASE_PRINCIPAL_ID(N' + QUOTENAME(@app, '''') + N') IS NULL CREATE USER ' + QUOTENAME(@app) + N' FOR LOGIN ' + QUOTENAME(@app)
                     + N'; GRANT SELECT ON ' + QUOTENAME(@sch) + N'.' + QUOTENAME(@obj) + N' TO ' + QUOTENAME(@app) + N';';
            EXEC (@sql);
            PRINT @syn + ': ' + @app + ' may now READ ' + @db + '.' + @sch + '.' + @obj + ' (SELECT only).';
        END TRY
        BEGIN CATCH
            PRINT @syn + ': FAILED - ' + ERROR_MESSAGE();
        END CATCH
        FETCH NEXT FROM c INTO @syn, @base;
    END
    CLOSE c; DEALLOCATE c;
END
GO
/* ---------- proof: read the three core tables as portal_app (each should return a row count) ---------- */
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
