/* ==========================================================================================================
   27_user_passwords_readonly.sql    READ-ONLY. Server 127.0.0.1,1433, database LoanShareDB.
   Every statement here is a SELECT (or reads the SQL error log). Nothing is inserted, updated, deleted,
   granted, enabled, disabled or altered - no logins, no users, no passwords, no data, no settings.
   It is safe to run the whole file at once.
   A password is never stored - only a salted bcrypt HASH (PasswordHash). It cannot be read back.
   ========================================================================================================== */
USE LoanShareDB;
GO

/* 1. All portal users and password status (the hash itself is not shown) */
SELECT UsrBrCode, UsrCode1, UsrName, GrpCd, CodeDesc, Status,
       CASE WHEN PasswordHash IS NULL THEN 'NO PASSWORD SET' ELSE 'password set' END AS PasswordState,
       MustResetPassword, PasswordUpdatedAt
FROM dbo.UserMaster
ORDER BY UsrBrCode, UsrCode1;

/* 2. One user (change the code) */
SELECT UsrBrCode, UsrCode1, UsrName, Status, MustResetPassword, PasswordUpdatedAt,
       CASE WHEN PasswordHash IS NULL THEN 'NO PASSWORD SET' ELSE 'password set' END AS PasswordState
FROM dbo.UserMaster WHERE UsrCode1 = 'AAJ0151';

/* 3. Active users who never set a password / must reset / not changed for 90 days */
SELECT UsrBrCode, UsrCode1, UsrName, PasswordUpdatedAt
FROM dbo.UserMaster
WHERE Status = 1 AND (PasswordHash IS NULL OR MustResetPassword = 1 OR PasswordUpdatedAt < DATEADD(DAY, -90, GETDATE()));

/* 4. Who signed in / changed a password lately (portal audit logs) */
SELECT TOP 100 * FROM dbo.SVAuditLog ORDER BY 1 DESC;        -- Share Value portal
SELECT TOP 100 * FROM dbo.PortalAuditLog ORDER BY 1 DESC;    -- Share Security portal

/* 5. SQL logins: status only (existence, disabled, last password change, locked) */
SELECT name, is_disabled, create_date,
       LOGINPROPERTY(name,'PasswordLastSetTime') AS pwd_set,
       LOGINPROPERTY(name,'IsMustChange') AS must_change,
       LOGINPROPERTY(name,'IsLocked') AS locked,
       LOGINPROPERTY(name,'IsExpired') AS expired
FROM sys.sql_logins
ORDER BY name;

/* 6. Is the portal_app login and database user in place? */
SELECT name, is_disabled FROM sys.sql_logins WHERE name = 'portal_app';
SELECT name FROM sys.database_principals WHERE name = 'portal_app';
SELECT name, state_desc FROM sys.databases WHERE name = 'LoanShareDB';
SELECT dp.name, dp.type_desc, p.permission_name, p.state_desc
FROM sys.database_principals dp
LEFT JOIN sys.database_permissions p ON p.grantee_principal_id = dp.principal_id AND p.permission_name = 'CONNECT'
WHERE dp.name = 'portal_app';

/* 7. Server mode: 1 = Windows-only (SQL logins always refused), 0 = mixed mode (OK) */
SELECT SERVERPROPERTY('IsIntegratedSecurityOnly') AS WindowsOnlyMode;
SELECT @@SERVERNAME AS ServerName;

/* 8. Who is in the sysadmin role */
SELECT p.name FROM sys.server_role_members m
JOIN sys.server_principals r ON r.principal_id = m.role_principal_id AND r.name = 'sysadmin'
JOIN sys.server_principals p ON p.principal_id = m.member_principal_id;

/* 9. All server logins, newest first */
SELECT name, is_disabled, create_date FROM sys.server_principals WHERE type IN ('S','U') ORDER BY create_date DESC;

/* 10. Failed sign-in attempts and portal_app messages (reads the SQL error log) */
EXEC xp_readerrorlog 0, 1, N'Login failed';
EXEC xp_readerrorlog 0, 1, N'portal_app';

/* 11. Connections from outside the 192.168.* network */
SELECT s.session_id, s.login_name, s.host_name, s.program_name, c.client_net_address, s.login_time
FROM sys.dm_exec_sessions s JOIN sys.dm_exec_connections c ON c.session_id = s.session_id
WHERE s.is_user_process = 1 AND c.client_net_address NOT LIKE '192.168.%'
  AND c.client_net_address NOT IN ('<local machine>','127.0.0.1','::1');

/* 12. Server activity */
SELECT COUNT(*) AS open_connections FROM sys.dm_exec_connections;
SELECT TOP 10 wait_type, wait_time_ms FROM sys.dm_os_wait_stats ORDER BY wait_time_ms DESC;

/* 13. Risky settings, jobs, assemblies, linked servers (look only) */
SELECT name, value_in_use FROM sys.configurations WHERE name IN ('xp_cmdshell','Ole Automation Procedures');
SELECT name, enabled, date_created FROM msdb.dbo.sysjobs ORDER BY date_created DESC;
SELECT a.name, a.create_date, a.permission_set_desc FROM sys.assemblies a WHERE a.is_user_defined = 1;
SELECT name FROM master.sys.procedures WHERE is_auto_executed = 1;
SELECT name, data_source FROM sys.servers;

/* To set or reset a PORTAL user's password, do not use SQL. On the portal PC (security portal folder) run:
     npm run reset-password -- AAJ0151      random temporary password, shown once, forced change at first sign-in
     npm run issue-passwords                the same for many users at once                                     */