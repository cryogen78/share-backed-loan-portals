/* ==========================================================================================================
   26_change_requests.sql      Run once in SSMS (administrator) on 127.0.0.1,1433 / LoanShareDB, AFTER 25_dbedit_changelog.sql.
   Switches on "change requests" for the SQL editor / data editor of the Share Value portal (tab Database):
     * nobody changes or deletes data directly any more: an administrator (SV_DBADMIN_USERCODES) ASKS for a change,
     * only a user named in SV_DBAUTH_USERCODES - never the person who asked - can authorize it,
     * every request, who decided and what happened is kept in dbo.DbChangeRequest; every changed row is kept in dbo.DbChangeLog
       (now also showing the request number and the authorizer).
   The data lives where all the other tables live: server 127.0.0.1,1433, database LoanShareDB.
   ========================================================================================================== */
USE LoanShareDB;
GO
IF OBJECT_ID(N'dbo.DbChangeLog', N'U') IS NULL BEGIN RAISERROR('Run 25_dbedit_changelog.sql first.', 16, 1); RETURN; END;
GO
IF COL_LENGTH(N'dbo.DbChangeLog', N'RequestId') IS NULL
    ALTER TABLE dbo.DbChangeLog ADD RequestId BIGINT NULL, ApprovedBy VARCHAR(30) NULL, ApprovedByName VARCHAR(100) NULL;
GO
IF OBJECT_ID(N'dbo.DbChangeRequest', N'U') IS NULL
CREATE TABLE dbo.DbChangeRequest (
    RequestId       BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_DbChangeRequest PRIMARY KEY,
    RequestedAt     DATETIME       NOT NULL CONSTRAINT DF_DbChangeRequest_At DEFAULT (GETDATE()),
    RequestedBy     VARCHAR(30)    NOT NULL,
    RequestedByName VARCHAR(100)   NULL,
    Kind            VARCHAR(5)     NOT NULL CONSTRAINT CK_DbChangeRequest_Kind CHECK (Kind IN ('SQL', 'ROW')),
    Operation       VARCHAR(10)    NOT NULL CONSTRAINT CK_DbChangeRequest_Op CHECK (Operation IN ('UPDATE', 'DELETE', 'INSERT')),
    TableName       VARCHAR(60)    NOT NULL,
    Statement       NVARCHAR(2000) NOT NULL,          -- the change in SQL words (for people to read)
    Payload         NVARCHAR(MAX)  NOT NULL,          -- the checked plan, the keys of the rows and a hash of them (JSON) - this is what is carried out
    Preview         NVARCHAR(MAX)  NULL,              -- the rows as they were when the request was made (first 50)
    AffectedRows    INT            NOT NULL,
    Reason          NVARCHAR(300)  NOT NULL,
    Status          VARCHAR(10)    NOT NULL CONSTRAINT DF_DbChangeRequest_Status DEFAULT ('PENDING') CONSTRAINT CK_DbChangeRequest_Status CHECK (Status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'FAILED')),
    DecidedAt       DATETIME       NULL,
    DecidedBy       VARCHAR(30)    NULL,
    DecidedByName   VARCHAR(100)   NULL,
    DecisionNote    NVARCHAR(300)  NULL,
    ResultNote      NVARCHAR(500)  NULL,
    IpAddress       VARCHAR(64)    NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_DbChangeRequest_Status' AND object_id = OBJECT_ID(N'dbo.DbChangeRequest'))
    CREATE INDEX IX_DbChangeRequest_Status ON dbo.DbChangeRequest (Status, RequestId);
GO
-- a request can never be deleted, and once decided it can never be changed again
IF OBJECT_ID(N'dbo.trg_DbChangeRequest_NoDelete', N'TR') IS NOT NULL DROP TRIGGER dbo.trg_DbChangeRequest_NoDelete;
GO
CREATE TRIGGER dbo.trg_DbChangeRequest_NoDelete ON dbo.DbChangeRequest INSTEAD OF DELETE AS
BEGIN
    RAISERROR('A change request cannot be deleted.', 16, 1);
END;
GO
IF OBJECT_ID(N'dbo.trg_DbChangeRequest_Frozen', N'TR') IS NOT NULL DROP TRIGGER dbo.trg_DbChangeRequest_Frozen;
GO
CREATE TRIGGER dbo.trg_DbChangeRequest_Frozen ON dbo.DbChangeRequest AFTER UPDATE AS
BEGIN
    IF EXISTS (SELECT 1 FROM deleted WHERE Status <> 'PENDING')
    BEGIN
        RAISERROR('A decided change request cannot be changed.', 16, 1);
        ROLLBACK TRANSACTION;
    END;
END;
GO
-- the portal's login: read and ask; it may only fill in the decision columns (the statement and the plan can never be altered)
DECLARE @l sysname = N'portal_app', @sql nvarchar(max) = N'';          -- the login of the Share Value portal
IF SUSER_ID(@l) IS NULL BEGIN RAISERROR('Login %s does not exist. Change @l.', 16, 1, @l); RETURN; END;
DECLARE @q nvarchar(300) = QUOTENAME(@l);
SET @sql += N'GRANT SELECT, INSERT ON dbo.DbChangeRequest TO ' + @q + N';';
SET @sql += N'GRANT UPDATE (Status, DecidedAt, DecidedBy, DecidedByName, DecisionNote, ResultNote) ON dbo.DbChangeRequest TO ' + @q + N';';
EXEC (@sql);
SELECT N'Change requests ready' AS Result, (SELECT COUNT(*) FROM dbo.DbChangeRequest) AS RequestsSoFar;
GO
