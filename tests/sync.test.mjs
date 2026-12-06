import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openGymDatabase, createClient, updateClient, deleteClient, registerVisit, getState } from "../server/database.mjs";
import { initSync, createSyncExport } from "../server/sync.mjs";
import { findClientByMemberCode } from "../app/member-code.mjs";

test("códigos únicos, permanentes y no reutilizables; búsqueda exacta", () => {
  const db = openGymDatabase(":memory:");
  try {
    const clients = Array.from({length: 25}, (_, i) => createClient(db, {name: `Cliente ${i}`, phone: "10000001"}).client);
    assert.equal(new Set(clients.map(c => c.memberCode)).size, 25);
    assert.equal(new Set(clients.map(c => c.accessCode)).size, 25);
    for (const c of clients) assert.match(c.accessCode, /^[0-8]\d{3}$/);
    for (const c of clients) assert.match(c.memberCode, /^1\d{7}$/);
    const first = clients[0];
    assert.equal(updateClient(db, first.id, {name: "Editado", memberCode: "19999999"}).memberCode, first.memberCode);
    assert.equal(updateClient(db, first.id, {accessCode:"9999"}).accessCode, first.accessCode);
    initSync(db);
    assert.equal(getState(db).clients.find(c => c.id === first.id).memberCode, first.memberCode);
    assert.equal(getState(db).clients.find(c => c.id === first.id).accessCode, first.accessCode);
    deleteClient(db, clients[24].id);
    assert.equal(createClient(db, {name: "Nuevo", phone: "70000000"}).client.memberCode, "10000026");
    assert.equal(findClientByMemberCode(clients, first.accessCode).id, first.id);
    assert.equal(findClientByMemberCode(clients, first.memberCode), undefined);
    assert.equal(findClientByMemberCode(clients, first.accessCode.slice(1)), undefined);
    assert.equal(findClientByMemberCode(clients, first.token), undefined);
    assert.equal(findClientByMemberCode(clients, "70000000"), undefined);
    assert.throws(() => db.prepare("UPDATE clients SET member_code=? WHERE id=?").run(first.memberCode, clients[1].id), /UNIQUE/);
    assert.throws(() => db.prepare("UPDATE clients SET access_code='9999' WHERE id=?").run(first.id), /permanente/);
    assert.equal(db.prepare("SELECT code FROM sync_access_codes WHERE client_id=?").get(clients[24].id).code,clients[24].accessCode);
  } finally { db.close(); }
});

test("migra una base anterior sin cambiar QR, ingresos o membresías", () => {
  const directory = mkdtempSync(join(tmpdir(), "monster-legacy-test-"));
  const path = join(directory, "legacy.sqlite");
  let db = openGymDatabase(path);
  try {
    const client = createClient(db, {name:"Anterior",phone:"70000000"}).client;
    registerVisit(db, client.id);
    db.exec(`DROP TRIGGER sync_client_deleted; DROP TRIGGER sync_profile_update; DROP TRIGGER sync_activity_origin;
      DROP INDEX clients_member_code_idx; ALTER TABLE clients DROP COLUMN member_code;
      ALTER TABLE clients DROP COLUMN profile_updated_at; ALTER TABLE activities DROP COLUMN membership_id;
      ALTER TABLE activities DROP COLUMN origin_id; DROP TABLE sync_identity; DROP TABLE sync_member_codes; DROP TABLE sync_legacy_baselines;`);
    const before = db.prepare("SELECT * FROM clients").get();
    const events = db.prepare("SELECT id FROM activities ORDER BY id").all();
    db.close(); db = openGymDatabase(path);
    const after = db.prepare("SELECT * FROM clients").get();
    for (const key of Object.keys(before)) assert.equal(after[key], before[key]);
    assert.match(after.member_code, /^1\d{7}$/);
    assert.deepEqual(db.prepare("SELECT id FROM activities ORDER BY id").all(), events);
    assert.equal(db.prepare("SELECT membership_id FROM activities WHERE type='visita'").get().membership_id, client.membershipId);
  } finally { db.close(); rmSync(directory, {recursive:true,force:true}); }
});

test("exporta WAL completo, activos y eventos estables para importar más de una vez", () => {
  const directory = mkdtempSync(join(tmpdir(), "monster-export-test-"));
  const db = openGymDatabase(join(directory, "live.sqlite"));
  const exports = [];
  try {
    mkdirSync(join(directory, "uploads"));
    writeFileSync(join(directory, "uploads", "photo.png"), "photo-bytes");
    const client = createClient(db, {name:"Exportado",phone:"70000000",photo:"/uploads/photo.png"}).client;
    const removed = createClient(db, {name:"Eliminado",phone:"71111111"}).client;
    deleteClient(db, removed.id);
    for (let i = 0; i < 5; i++) registerVisit(db, client.id);
    for (let i = 0; i < 2; i++) exports.push(createSyncExport(db, join(directory,"uploads")));
    const a = new DatabaseSync(exports[0].path, {readOnly:true});
    const b = new DatabaseSync(exports[1].path, {readOnly:true});
    try {
      assert.equal(a.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
      assert.equal(a.prepare("PRAGMA foreign_key_check").all().length,0);
      assert.equal(a.prepare("SELECT member_code FROM clients").get().member_code,client.memberCode);
      assert.equal(a.prepare("SELECT access_code FROM clients").get().access_code,client.accessCode);
      assert.equal(a.prepare("SELECT version FROM sync_manifest").get().version,2);
      assert.equal(Buffer.from(a.prepare("SELECT bytes FROM sync_assets").get().bytes).toString(),"photo-bytes");
      assert.equal(a.prepare("SELECT client_id FROM sync_deleted_clients").get().client_id,removed.id);
      const visits = a.prepare("SELECT * FROM activities WHERE type IN ('visita','premio')").all();
      assert.equal(visits.length,5);
      assert.ok(visits.every(v => v.membership_id === client.membershipId && v.origin_id));
      assert.deepEqual(visits,b.prepare("SELECT * FROM activities WHERE type IN ('visita','premio')").all());
      // Contract example for the future kiosk: local UUIDs + remote UUIDs, never SUM(c.visits).
      const kiosk = new Map(Array.from({length:5},(_,i)=>[`kiosk-${i}`, {id:`kiosk-${i}`} ]));
      for (const event of [...visits,...visits]) kiosk.set(event.id,event);
      assert.equal(kiosk.size,10);
      assert.notEqual(a.prepare("SELECT export_id FROM sync_manifest").get().export_id,b.prepare("SELECT export_id FROM sync_manifest").get().export_id);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='sync_manifest'").get().n,0);
    } finally { a.close(); b.close(); }
    const insert = db.prepare("INSERT INTO activities(id,client_id,client_name,type,description,created_at) VALUES (?,?,?,'visita','Anterior',?)");
    for (let i=0;i<1005;i++) insert.run(`old-${i}`,client.id,"Exportado",new Date().toISOString());
    const full = createSyncExport(db,join(directory,"uploads")); exports.push(full);
    const snapshot = new DatabaseSync(full.path,{readOnly:true});
    assert.equal(snapshot.prepare("SELECT COUNT(*) AS n FROM activities").get().n,1011);
    snapshot.close();
    assert.throws(()=>createSyncExport(db,join(directory,"missing")));
  } finally {
    for (const item of exports) {item.cleanup(); assert.equal(existsSync(item.path),false);}
    db.close(); rmSync(directory,{recursive:true,force:true});
  }
});
