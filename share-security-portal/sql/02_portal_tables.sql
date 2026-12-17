/* Run in SSMS against LoanShareDB AFTER confirming it contains dbo.UserMaster. This creates the portal session and audit tables.
   Adds only the portal's own session and audit tables. Safe to re-run; never drops or deletes anything. */
USE LoanShareDB;
GO
IF OBJECT_ID(N'dbo.UserMaster', N'U') IS NULL
BEGIN
    RAISERROR('dbo.UserMaster is missing from LoanShareDB. Run the required UserMaster setup first or target the correct database.', 16, 1);
    RETURN;
END;
GO
IF OBJECT_ID(N'dbo.PortalSession', N'U') IS NULL
CREATE TABLE dbo.PortalSession (
    SessionHash CHAR(64)    NOT NULL CONSTRAINT PK_PortalSession PRIMARY KEY,
    UsrCode1    VARCHAR(20) NOT NULL,
    UsrBrCode   INT         NOT NULL,
    CreatedAt   DATETIME2(0) NOT NULL CONSTRAINT DF_PortalSession_CreatedAt DEFAULT SYSUTCDATETIME(),
    ExpiresAt   DATETIME2(0) NOT NULL,
    CONSTRAINT FK_PortalSession_UserMaster FOREIGN KEY (UsrCode1, UsrBrCode) REFERENCES dbo.UserMaster (UsrCode1, UsrBrCode)
);
GO
IF OBJECT_ID(N'dbo.PortalAuditLog', N'U') IS NULL
CREATE TABLE dbo.PortalAuditLog (
    AuditId    BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_PortalAuditLog PRIMARY KEY,
    CreatedAt  DATETIME2(0)  NOT NULL CONSTRAINT DF_PortalAuditLog_CreatedAt DEFAULT SYSUTCDATETIME(),
    UsrCode1   VARCHAR(20)   NULL,
    UsrBrCode  INT           NULL,
    Action     VARCHAR(100)  NOT NULL,
    EntityType VARCHAR(50)   NULL,
    EntityKey  NVARCHAR(200) NULL,
    Details    NVARCHAR(4000) NULL,
    IpAddress  VARCHAR(64)   NULL,
    UserAgent  NVARCHAR(500) NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_PortalAuditLog_Action_Key' AND object_id = OBJECT_ID(N'dbo.PortalAuditLog'))
CREATE INDEX IX_PortalAuditLog_Action_Key ON dbo.PortalAuditLog (Action, EntityKey, CreatedAt);
GO
