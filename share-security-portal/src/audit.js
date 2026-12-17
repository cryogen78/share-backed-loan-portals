const { query, vc } = require('./db');
async function audit(req, action, entityType = null, entityKey = null, details = null) {
  try {
    await query(`INSERT dbo.PortalAuditLog(UsrCode1, UsrBrCode, Action, EntityType, EntityKey, Details, IpAddress, UserAgent)
      VALUES (@code, @br, @action, @etype, @ekey, @details, @ip, @ua)`, {
      code: vc(req.user?.userCode ?? null, 20), br: req.user?.brCode ?? null,
      action: String(action).slice(0, 100), etype: entityType, ekey: entityKey == null ? null : String(entityKey).slice(0, 200),
      details: details == null ? null : JSON.stringify(details).slice(0, 4000),
      ip: String(req.ip || req.socket.remoteAddress || '').slice(0, 64),
      ua: String(req.get('user-agent') || '').slice(0, 500)
    });
  } catch (e) { console.error('[audit] Failed to write audit record:', e.message); }
}
module.exports = { audit };
