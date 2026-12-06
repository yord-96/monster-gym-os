import { randomUUID, randomInt } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

const addColumn = (db, table, name, type) => {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
};

// Web owns 10000001..19999999. Other installations must reserve a different range.
export function allocateMemberCode(db, clientId) {
  const previous = db.prepare("SELECT code FROM sync_member_codes WHERE client_id=?").get(clientId);
  if (previous) return previous.code;
  const number = Number(db.prepare("SELECT COALESCE(MAX(CAST(code AS INTEGER)),10000000)+1 AS n FROM sync_member_codes WHERE code BETWEEN '10000000' AND '19999999'").get().n);
  if (number > 19999999) throw new Error("Se agotó el rango de códigos de la web.");
  const code = String(number);
  db.prepare("INSERT INTO sync_member_codes(code,client_id) VALUES (?,?)").run(code, clientId);
  return code;
}

// 0000..8999 belong to the web; 9000..9999 are reserved for ONE offline kiosk.
// Call inside a write transaction. Reservations survive client deletion.
export function allocateAccessCode(db, clientId) {
  const previous = db.prepare("SELECT code FROM sync_access_codes WHERE client_id=?").get(clientId);
  if (previous) return previous.code;
  const used = new Set(db.prepare("SELECT code FROM sync_access_codes").all().map(row => row.code));
  const start = randomInt(9000);
  for (let offset = 0; offset < 9000; offset++) {
    const code = String((start + offset) % 9000).padStart(4, "0");
    if (used.has(code)) continue;
    db.prepare("INSERT INTO sync_access_codes(code,client_id) VALUES (?,?)").run(code, clientId);
    return code;
  }
  throw new Error("Se agotaron los 9000 códigos de 4 dígitos disponibles para la web. No se pueden reutilizar códigos anteriores.");
}

export function initSync(db) {
  db.exec("BEGIN IMMEDIATE");
  try {
    addColumn(db, "clients", "member_code", "TEXT");
    addColumn(db, "clients", "access_code", "TEXT");
    addColumn(db, "clients", "profile_updated_at", "TEXT");
    addColumn(db, "activities", "membership_id", "TEXT");
    addColumn(db, "activities", "origin_id", "TEXT");
    db.exec(`
      CREATE TABLE IF NOT EXISTS sync_identity (singleton INTEGER PRIMARY KEY CHECK(singleton=1), origin_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sync_member_codes (code TEXT PRIMARY KEY, client_id TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS sync_access_codes (code TEXT PRIMARY KEY NOT NULL CHECK(length(code)=4 AND code NOT GLOB '*[^0-9]*'), client_id TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS sync_deleted_clients (client_id TEXT PRIMARY KEY, deleted_at TEXT NOT NULL, member_code TEXT);
      CREATE TABLE IF NOT EXISTS sync_legacy_baselines (entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, missing_visits INTEGER NOT NULL, PRIMARY KEY(entity_type,entity_id));
    `);
    db.prepare("INSERT OR IGNORE INTO sync_identity VALUES (1,?)").run(randomUUID());
    for (const row of db.prepare("SELECT id,member_code FROM clients ORDER BY created_at,id").all()) {
      if (row.member_code) db.prepare("INSERT OR IGNORE INTO sync_member_codes VALUES (?,?)").run(row.member_code, row.id);
      else db.prepare("UPDATE clients SET member_code=? WHERE id=?").run(allocateMemberCode(db, row.id), row.id);
    }
    // Reserve existing values before allocating any new ones. Fail on conflicts.
    for (const row of db.prepare("SELECT id,access_code FROM clients WHERE access_code IS NOT NULL").all()) {
      const reservation = db.prepare("SELECT code FROM sync_access_codes WHERE client_id=?").get(row.id);
      if (reservation && reservation.code !== row.access_code) throw new Error("Conflicto de código de acceso. Se canceló la migración.");
      if (!reservation) db.prepare("INSERT INTO sync_access_codes VALUES (?,?)").run(row.access_code,row.id);
    }
    for (const row of db.prepare("SELECT id FROM clients WHERE access_code IS NULL ORDER BY created_at,id").all()) {
      db.prepare("UPDATE clients SET access_code=? WHERE id=?").run(allocateAccessCode(db,row.id),row.id);
    }
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS clients_member_code_idx ON clients(member_code);
      CREATE UNIQUE INDEX IF NOT EXISTS clients_access_code_idx ON clients(access_code);
      CREATE TRIGGER IF NOT EXISTS access_code_required BEFORE INSERT ON clients
      WHEN NEW.access_code IS NULL OR length(NEW.access_code)!=4 OR NEW.access_code GLOB '*[^0-9]*'
      BEGIN SELECT RAISE(ABORT,'Código de acceso inválido'); END;
      CREATE TRIGGER IF NOT EXISTS access_code_immutable BEFORE UPDATE OF access_code ON clients
      WHEN OLD.access_code IS NOT NULL AND NEW.access_code IS NOT OLD.access_code
      BEGIN SELECT RAISE(ABORT,'El código de acceso es permanente'); END;
      UPDATE clients SET profile_updated_at=created_at WHERE profile_updated_at IS NULL;
      UPDATE activities SET origin_id=(SELECT origin_id FROM sync_identity) WHERE origin_id IS NULL;
      UPDATE activities SET membership_id=(
        SELECT m.id FROM memberships m WHERE m.client_id=activities.client_id
        AND m.starts_at<=activities.created_at AND (m.ended_at IS NULL OR activities.created_at<=m.ended_at)
        ORDER BY m.starts_at DESC,m.created_at DESC LIMIT 1
      ) WHERE membership_id IS NULL AND type IN ('visita','premio');
      INSERT OR IGNORE INTO sync_legacy_baselines
        SELECT 'client',c.id,MAX(0,c.visits-(SELECT COUNT(*) FROM activities a WHERE a.client_id=c.id AND a.type IN ('visita','premio'))) FROM clients c;
      INSERT OR IGNORE INTO sync_legacy_baselines
        SELECT 'membership',m.id,MAX(0,m.sessions_used-(SELECT COUNT(*) FROM activities a WHERE a.membership_id=m.id AND a.type IN ('visita','premio'))) FROM memberships m;
      CREATE TRIGGER IF NOT EXISTS sync_profile_update AFTER UPDATE OF name,phone,photo,manual_suspended,gender ON clients
      BEGIN UPDATE clients SET profile_updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS sync_client_deleted BEFORE DELETE ON clients
      BEGIN INSERT OR REPLACE INTO sync_deleted_clients VALUES (OLD.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'),OLD.member_code); END;
      CREATE TRIGGER IF NOT EXISTS sync_activity_origin AFTER INSERT ON activities WHEN NEW.origin_id IS NULL
      BEGIN UPDATE activities SET origin_id=(SELECT origin_id FROM sync_identity) WHERE id=NEW.id; END;
    `);
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

// VACUUM INTO captures committed WAL data, unlike copying the live .sqlite file.
// Return a standalone snapshot; never modify the live database for an export.
export function createSyncExport(db, uploadsRoot = resolve("uploads")) {
  const directory = mkdtempSync(join(tmpdir(), "monster-sync-"));
  const path = join(directory, "monster-web.sqlite");
  let snapshot;
  try {
    db.prepare("VACUUM INTO ?").run(path);
    snapshot = new DatabaseSync(path);
    snapshot.exec(`
      PRAGMA journal_mode=DELETE;
      DROP TABLE IF EXISTS sync_manifest;
      DROP TABLE IF EXISTS sync_assets;
      CREATE TABLE sync_manifest (version INTEGER NOT NULL, export_id TEXT NOT NULL, origin_id TEXT NOT NULL, exported_at TEXT NOT NULL, mode TEXT NOT NULL);
      CREATE TABLE sync_assets (path TEXT PRIMARY KEY, bytes BLOB NOT NULL);
    `);
    snapshot.prepare("INSERT INTO sync_manifest VALUES (2,?,?,?,'merge')").run(randomUUID(), snapshot.prepare("SELECT origin_id FROM sync_identity").get().origin_id, new Date().toISOString());
    const references = snapshot.prepare(`SELECT photo AS path FROM clients UNION SELECT voucher_path FROM payments UNION SELECT voucher_path FROM cash_receipts UNION SELECT value FROM settings WHERE key='payment_qr_url'`).all();
    for (const { path: reference } of references) {
      if (!reference?.startsWith("/uploads/")) continue;
      const root = realpathSync(uploadsRoot);
      const absolute = realpathSync(resolve(root, reference.slice("/uploads/".length)));
      if (!absolute.startsWith(root + sep)) throw new Error("Ruta de imagen inválida en la exportación.");
      snapshot.prepare("INSERT OR IGNORE INTO sync_assets VALUES (?,?)").run(reference, readFileSync(absolute));
    }
    snapshot.close(); snapshot = null;
    return { path, cleanup: () => rmSync(directory, { recursive: true, force: true }) };
  } catch (error) {
    snapshot?.close();
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
