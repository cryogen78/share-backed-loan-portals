/* ============================================================
   09_core_details_and_auditor.sql   (run in SSMS on LoanShareDB as a DBA, once; safe to re-run)

   1) Core banking details: lets the portal read ALL columns of CoreAccount (account master) and CoreSanction (sanction / limit rows)
      to show the "Core banking record" panel. READ-ONLY.
   2) Auditor ("god mode"): two small tables (auditor logins + their sessions) and the minimum rights the portal login needs.
      The portal login (portal_app) can NOT insert auditors or change their passwords: only a DBA can, using the SQL that
      `node scripts/make-auditor.js` prints.
   ============================================================ */
USE LoanShareDB;
GO

/* 1) Core banking: table-level read access (replaces the column-level grants from 07). */
GRANT SELECT ON dbo.CoreAccount TO portal_app;
GRANT SELECT ON dbo.CoreSanction TO portal_app;
GO

/* 2) Auditor tables */
IF OBJECT_ID(N'dbo.PortalAuditor', N'U') IS NULL
CREATE TABLE dbo.PortalAuditor (
    AuditorId    VARCHAR(20)   NOT NULL CONSTRAINT PK_PortalAuditor PRIMARY KEY,
    DisplayName  NVARCHAR(100) NULL,
    PasswordHash VARCHAR(100)  NOT NULL,
    IsActive     BIT           NOT NULL CONSTRAINT DF_PortalAuditor_IsActive DEFAULT 1,
    CreatedAt    DATETIME2(0)  NOT NULL CONSTRAINT DF_PortalAuditor_CreatedAt DEFAULT SYSUTCDATETIME(),
    LastLoginAt  DATETIME2(0)  NULL
);
GO
IF OBJECT_ID(N'dbo.PortalAuditorSession', N'U') IS NULL
CREATE TABLE dbo.PortalAuditorSession (
    SessionHash CHAR(64)     NOT NULL CONSTRAINT PK_PortalAuditorSession PRIMARY KEY,
    AuditorId   VARCHAR(20)  NOT NULL CONSTRAINT FK_PortalAuditorSession_Auditor FOREIGN KEY REFERENCES dbo.PortalAuditor (AuditorId),
    CreatedAt   DATETIME2(0) NOT NULL CONSTRAINT DF_PortalAuditorSession_CreatedAt DEFAULT SYSUTCDATETIME(),
    ExpiresAt   DATETIME2(0) NOT NULL
);
GO
GRANT SELECT                          ON dbo.PortalAuditor        TO portal_app;
GRANT UPDATE (LastLoginAt)            ON dbo.PortalAuditor        TO portal_app;
GRANT SELECT, INSERT, DELETE          ON dbo.PortalAuditorSession TO portal_app;
GO

/* 3) Create the first auditor: run  node scripts/make-auditor.js AUD001 "Internal Audit"  and execute the SQL it prints. */

/* 4) OPTIONAL discovery: which core banking tables / columns mention securities, shares, collateral, pledge, lien, margin ...
      Run this and send me the result if the "Core banking record" panel does not show the security details you expect. */
SELECT t.name AS TableName, c.name AS ColumnName, ty.name AS DataType
FROM sys.tables t
JOIN sys.columns c ON c.object_id = t.object_id
JOIN sys.types ty ON ty.user_type_id = c.user_type_id
WHERE c.name LIKE '%Secur%' OR c.name LIKE '%Collat%' OR c.name LIKE '%Pledge%' OR c.name LIKE '%Lien%' OR c.name LIKE '%Share%'
   OR c.name LIKE '%Margin%' OR c.name LIKE '%Depos%' OR t.name LIKE '%Secur%' OR t.name LIKE '%Collat%'
ORDER BY t.name, c.column_id;
GO
