/* ==========================================================================================================
   22_v2_permissions.sql     Run ONCE in SSMS (administrator) on LoanShareDB after 20 and 21. Safe to re-run.
   Set the two logins below. They are normally the same login (portal_app). Nothing here grants DELETE on any business table:
   deleting / re-pricing / restoring goes through the stored procedures only.
   ========================================================================================================== */
USE LoanShareDB;
GO
DECLARE @valueLogin sysname = N'portal_app';     -- login of the Share Value & Margin portal (D:\share-value-portal\.env  DB_USER)
DECLARE @entryLogin sysname = N'portal_app';     -- login of the Share Security Entry portal (D:\share-security-portal\.env  DB_USER)
DECLARE @sql nvarchar(max) = N'', @l sysname, @i int = 0;
WHILE @i < 2
BEGIN
    SET @i += 1; SET @l = CASE WHEN @i = 1 THEN @valueLogin ELSE @entryLogin END;
    IF SUSER_ID(@l) IS NULL BEGIN RAISERROR('Login %s does not exist on this server. Create it first or change the name at the top.', 16, 1, @l); RETURN; END;
    IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = @l) SET @sql += N'CREATE USER ' + QUOTENAME(@l) + N' FOR LOGIN ' + QUOTENAME(@l) + N';';
END;
-- both portals: read everything they show
SET @i = 0;
WHILE @i < 2
BEGIN
    SET @i += 1; SET @l = CASE WHEN @i = 1 THEN @valueLogin ELSE @entryLogin END;
    SELECT @sql += N'GRANT SELECT ON dbo.' + t + N' TO ' + QUOTENAME(@l) + N';'
    FROM (SELECT N'ShareCompany' AS t UNION ALL SELECT N'ShareCompanyHistory' UNION ALL SELECT N'ShareCompanyAlias' UNION ALL SELECT N'ShareMarketValue' UNION ALL SELECT N'ShareMarketData'
          UNION ALL SELECT N'ShareUploadBatch' UNION ALL SELECT N'AccountMarginSnapshot' UNION ALL SELECT N'AccountMarginLine' UNION ALL SELECT N'DelistedShareReview'
          UNION ALL SELECT N'SecurityMaster' UNION ALL SELECT N'SecurityMasterHistory' UNION ALL SELECT N'BalanceFetchingData' UNION ALL SELECT N'vw_SecurityCurrentValue') x
    WHERE OBJECT_ID(N'dbo.' + t) IS NOT NULL;
    IF OBJECT_ID(N'dbo.vw_SV_Outstanding') IS NOT NULL SET @sql += N'GRANT SELECT ON dbo.vw_SV_Outstanding TO ' + QUOTENAME(@l) + N';';
    -- checker decisions on delisted shares are written from both portals
    SET @sql += N'GRANT INSERT ON dbo.DelistedShareReview TO ' + QUOTENAME(@l) + N';';
    SET @sql += N'GRANT INSERT ON dbo.ShareCompanyAlias TO ' + QUOTENAME(@l) + N';';
    SET @sql += N'GRANT EXECUTE ON dbo.usp_SV_RestoreEntry TO ' + QUOTENAME(@l) + N';';
END;
-- Share Value portal only: the upload itself
SET @sql += N'GRANT INSERT, UPDATE ON dbo.ShareUploadBatch TO ' + QUOTENAME(@valueLogin) + N';';
SET @sql += N'GRANT INSERT ON dbo.ShareUploadFile TO ' + QUOTENAME(@valueLogin) + N'; GRANT SELECT ON dbo.ShareUploadFile TO ' + QUOTENAME(@valueLogin) + N';';
SET @sql += N'GRANT INSERT ON dbo.ShareMarketData TO ' + QUOTENAME(@valueLogin) + N';';
SET @sql += N'GRANT INSERT ON dbo.AccountMarginSnapshot TO ' + QUOTENAME(@valueLogin) + N'; GRANT INSERT ON dbo.AccountMarginLine TO ' + QUOTENAME(@valueLogin) + N';';
SET @sql += N'GRANT EXECUTE ON dbo.usp_SV_SyncCompanies TO ' + QUOTENAME(@valueLogin) + N'; GRANT EXECUTE ON dbo.usp_SV_RepriceEntries TO ' + QUOTENAME(@valueLogin) + N';';
SET @sql += N'GRANT EXECUTE ON dbo.usp_SV_DeleteUpload TO ' + QUOTENAME(@valueLogin) + N';';
EXEC (@sql);
PRINT 'Permissions granted.';
GO
