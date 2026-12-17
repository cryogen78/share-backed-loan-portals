/* Run this in LoanShareDB using SSMS.
   It preserves BalanceFetchingData, SecurityMaster, and ShareMarketValue.
   These auxiliary tables provide app identity, access control, policy, sessions and audit. */
USE LoanShareDB;
GO

IF OBJECT_ID('dbo.AppUsers','U') IS NULL
CREATE TABLE dbo.AppUsers (
  UserId BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AppUsers PRIMARY KEY,
  Email NVARCHAR(254) NOT NULL,
  PasswordHash NVARCHAR(100) NOT NULL,
  FullName NVARCHAR(150) NOT NULL,
  Role VARCHAR(20) NOT NULL,
  BranchCode INT NULL,
  Status VARCHAR(20) NOT NULL CONSTRAINT DF_AppUsers_Status DEFAULT 'PENDING',
  CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_AppUsers_CreatedAt DEFAULT SYSUTCDATETIME(),
  UpdatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_AppUsers_UpdatedAt DEFAULT SYSUTCDATETIME(),
  CONSTRAINT UQ_AppUsers_Email UNIQUE (Email),
  CONSTRAINT CK_AppUsers_Role CHECK (Role IN ('CUSTOMER','EMPLOYEE','ADMIN')),
  CONSTRAINT CK_AppUsers_Status CHECK (Status IN ('PENDING','ACTIVE','DISABLED'))
);
GO

IF OBJECT_ID('dbo.CustomerAccounts','U') IS NULL
CREATE TABLE dbo.CustomerAccounts (
  CustomerAccountId BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_CustomerAccounts PRIMARY KEY,
  UserId BIGINT NOT NULL,
  BrCode INT NOT NULL,
  AcNo CHAR(32) NOT NULL,
  ApprovedBy BIGINT NULL,
  ApprovedAt DATETIME2(0) NULL,
  CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_CustomerAccounts_CreatedAt DEFAULT SYSUTCDATETIME(),
  CONSTRAINT FK_CustomerAccounts_User FOREIGN KEY (UserId) REFERENCES dbo.AppUsers(UserId),
  CONSTRAINT FK_CustomerAccounts_Approver FOREIGN KEY (ApprovedBy) REFERENCES dbo.AppUsers(UserId),
  CONSTRAINT UQ_CustomerAccounts_User_Br_Ac UNIQUE (UserId, BrCode, AcNo)
);
GO

IF OBJECT_ID('dbo.BranchAccess','U') IS NULL
CREATE TABLE dbo.BranchAccess (
  UserId BIGINT NOT NULL,
  BrCode INT NOT NULL,
  GrantedBy BIGINT NULL,
  GrantedAt DATETIME2(0) NOT NULL CONSTRAINT DF_BranchAccess_GrantedAt DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_BranchAccess PRIMARY KEY (UserId, BrCode),
  CONSTRAINT FK_BranchAccess_User FOREIGN KEY (UserId) REFERENCES dbo.AppUsers(UserId),
  CONSTRAINT FK_BranchAccess_Grantor FOREIGN KEY (GrantedBy) REFERENCES dbo.AppUsers(UserId)
);
GO

IF OBJECT_ID('dbo.ShareRiskPolicy','U') IS NULL
CREATE TABLE dbo.ShareRiskPolicy (
  PolicyId INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ShareRiskPolicy PRIMARY KEY,
  SrNo INT NOT NULL,
  ShareCo CHAR(100) NOT NULL,
  ShareUnit INT NOT NULL,
  HaircutPct DECIMAL(9,4) NOT NULL,
  PermittedLtvPct DECIMAL(9,4) NOT NULL,
  EffectiveFrom DATETIME2(0) NOT NULL,
  EffectiveTo DATETIME2(0) NULL,
  UpdatedBy BIGINT NULL,
  UpdatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_ShareRiskPolicy_UpdatedAt DEFAULT SYSUTCDATETIME(),
  CONSTRAINT CK_ShareRiskPolicy_Haircut CHECK (HaircutPct >= 0 AND HaircutPct <= 100),
  CONSTRAINT CK_ShareRiskPolicy_LTV CHECK (PermittedLtvPct >= 0 AND PermittedLtvPct <= 100),
  CONSTRAINT FK_ShareRiskPolicy_User FOREIGN KEY (UpdatedBy) REFERENCES dbo.AppUsers(UserId)
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name=N'IX_ShareRiskPolicy_Lookup' AND object_id=OBJECT_ID(N'dbo.ShareRiskPolicy')) CREATE INDEX IX_ShareRiskPolicy_Lookup ON dbo.ShareRiskPolicy(SrNo, ShareCo, ShareUnit, EffectiveFrom DESC);
GO

IF OBJECT_ID('dbo.AuditLog','U') IS NULL
CREATE TABLE dbo.AuditLog (
  AuditId BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AuditLog PRIMARY KEY,
  UserId BIGINT NULL,
  Action NVARCHAR(100) NOT NULL,
  EntityType NVARCHAR(100) NULL,
  EntityKey NVARCHAR(300) NULL,
  Details NVARCHAR(MAX) NULL,
  IpAddress NVARCHAR(64) NULL,
  UserAgent NVARCHAR(500) NULL,
  CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_AuditLog_CreatedAt DEFAULT SYSUTCDATETIME(),
  CONSTRAINT FK_AuditLog_User FOREIGN KEY (UserId) REFERENCES dbo.AppUsers(UserId)
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name=N'IX_AuditLog_CreatedAt' AND object_id=OBJECT_ID(N'dbo.AuditLog')) CREATE INDEX IX_AuditLog_CreatedAt ON dbo.AuditLog(CreatedAt DESC);
GO

IF OBJECT_ID('dbo.AppSessions','U') IS NULL
CREATE TABLE dbo.AppSessions (
  SessionHash CHAR(64) NOT NULL CONSTRAINT PK_AppSessions PRIMARY KEY,
  UserId BIGINT NOT NULL,
  ExpiresAt DATETIME2(0) NOT NULL,
  CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_AppSessions_CreatedAt DEFAULT SYSUTCDATETIME(),
  CONSTRAINT FK_AppSessions_User FOREIGN KEY (UserId) REFERENCES dbo.AppUsers(UserId) ON DELETE CASCADE
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name=N'IX_AppSessions_ExpiresAt' AND object_id=OBJECT_ID(N'dbo.AppSessions')) CREATE INDEX IX_AppSessions_ExpiresAt ON dbo.AppSessions(ExpiresAt);
GO
