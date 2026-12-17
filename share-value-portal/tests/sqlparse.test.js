const assert = require('assert'); const P = require('../src/sqlparse');
const allowed = new Set(['SECURITYMASTER', 'SHARECOMPANY', 'SHAREMARKETVALUE', 'VW_SV_OUTSTANDING']);
const ok = s => { try { P.validateSelect(s, allowed); } catch (e) { assert.fail('should pass: ' + s + ' -> ' + e.message); } };
const bad = s => assert.throws(() => P.validateSelect(s, allowed), e => e.userError, 'should refuse: ' + s);
ok('SELECT TOP 10 * FROM SecurityMaster');
ok('select * from dbo.ShareCompany where Name like \'%TATA%\' order by Name;');
ok('SELECT a.ShareCo, b.Price FROM SecurityMaster a JOIN ShareMarketValue b ON a.ShareCo = b.ShareCo');
ok('WITH x AS (SELECT * FROM ShareCompany) SELECT * FROM x');
['DELETE FROM SecurityMaster', 'SELECT * FROM SecurityMaster; DROP TABLE SecurityMaster', 'SELECT * INTO t FROM SecurityMaster',
 'SELECT * FROM UserMaster', 'SELECT * FROM SecurityMaster -- x', 'SELECT * FROM OPENROWSET(a)', 'EXEC sp_who', 'SELECT * FROM sys.objects',
 'WITH x AS (SELECT 1) DELETE FROM SecurityMaster', 'SELECT @@version', "SELECT * FROM SecurityMaster FOR XML AUTO", 'UPDATE SecurityMaster SET Status=1'].forEach(bad);
const p = P.parseChange("UPDATE SecurityMaster SET ShareUnit = 50 WHERE BrCode = 1 AND AcNo = '123'"); assert.ok(p);
assert.throws(() => P.parseChange('DELETE FROM SecurityMaster'), e => e.userError);   // no WHERE
assert.throws(() => P.parseChange("DELETE FROM SecurityMaster WHERE 1=1; DROP TABLE x"), e => e.userError);
console.log('sql parser tests passed');
