/* ============================================================
   10_maintenance.sql   (run in SSMS on LoanShareDB as a DBA, once; safe to re-run)
   1) Small indexes so clean-up and sign-in checks stay fast as the tables grow.
   2) Audit-log archiving: moves PortalAuditLog rows older than N days into PortalAuditLogArchive (nothing is lost; the auditor view shows the live table).
      The portal login has NO right to delete from the audit log: only this procedure (run by a DBA / SQL Agent) does.
   ============================================================ */
USE LoanShareDB;
GO
IF OBJECT_ID(N'dbo.PortalSession', N'U') IS NULL PRINT 'dbo.PortalSession does not exist yet: run 02_portal_tables.sql / LoanShareDB_portal_login_tables_fix.sql, then this script again.';
ELSE IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_PortalSession_ExpiresAt' AND object_id = OBJECT_ID(N'dbo.PortalSession'))
    CREATE INDEX IX_PortalSession_ExpiresAt ON dbo.PortalSession (ExpiresAt);
IF OBJECT_ID(N'dbo.PortalAuditorSession', N'U') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_PortalAuditorSession_ExpiresAt' AND object_id = OBJECT_ID(N'dbo.PortalAuditorSession'))
    CREATE INDEX IX_PortalAuditorSession_ExpiresAt ON dbo.PortalAuditorSession (ExpiresAt);
IF OBJECT_ID(N'dbo.PortalAuditLog', N'U') IS NULL PRINT 'dbo.PortalAuditLog does not exist yet: run 02_portal_tables.sql / LoanShareDB_portal_login_tables_fix.sql, then this script again.';
ELSE IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_PortalAuditLog_CreatedAt' AND object_id = OBJECT_ID(N'dbo.PortalAuditLog'))
    CREATE INDEX IX_PortalAuditLog_CreatedAt ON dbo.PortalAuditLog (CreatedAt);
GO

IF OBJECT_ID(N'dbo.PortalAuditLogArchive', N'U') IS NULL
CREATE TABLE dbo.PortalAuditLogArchive (
    AuditId    BIGINT         NOT NULL CONSTRAINT PK_PortalAuditLogArchive PRIMARY KEY,
    CreatedAt  DATETIME2(0)   NOT NULL,
    UsrCode1   VARCHAR(20)    NULL,
    UsrBrCode  INT            NULL,
    Action     VARCHAR(100)   NOT NULL,
    EntityType VARCHAR(50)    NULL,
    EntityKey  NVARCHAR(200)  NULL,
    Details    NVARCHAR(4000) NULL,
    IpAddress  VARCHAR(64)    NULL,
    UserAgent  NVARCHAR(500)  NULL
);
GO
IF OBJECT_ID(N'dbo.usp_ArchivePortalAuditLog', N'P') IS NOT NULL DROP PROCEDURE dbo.usp_ArchivePortalAuditLog;
GO
CREATE PROCEDURE dbo.usp_ArchivePortalAuditLog @KeepDays INT = 180, @BatchSize INT = 5000
AS
BEGIN
    SET NOCOUNT ON;
    IF @KeepDays < 30 BEGIN RAISERROR('Keep at least 30 days.', 16, 1); RETURN; END;
    DECLARE @cut DATETIME2(0), @n INT, @total INT;
    SET @cut = DATEADD(day, -@KeepDays, SYSUTCDATETIME()); SET @n = 1; SET @total = 0;
    WHILE @n > 0
    BEGIN
        DELETE TOP (@BatchSize) FROM dbo.PortalAuditLog
        OUTPUT deleted.AuditId, deleted.CreatedAt, deleted.UsrCode1, deleted.UsrBrCode, deleted.Action, deleted.EntityType, deleted.EntityKey, deleted.Details, deleted.IpAddress, deleted.UserAgent
        INTO dbo.PortalAuditLogArchive (AuditId, CreatedAt, UsrCode1, UsrBrCode, Action, EntityType, EntityKey, Details, IpAddress, UserAgent)
        WHERE CreatedAt < @cut;
        SET @n = @@ROWCOUNT; SET @total = @total + @n;
    END;
    SELECT @total AS RowsArchived, @cut AS OlderThanUtc;
END;
GO

/* Try it:   EXEC dbo.usp_ArchivePortalAuditLog @KeepDays = 180;
   Schedule it monthly: SSMS > SQL Server Agent > Jobs > New Job > Step: EXEC LoanShareDB.dbo.usp_ArchivePortalAuditLog @KeepDays = 180;
   (the job runs as the Agent account, not as the portal login). */
