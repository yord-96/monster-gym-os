import test from "node:test";
import assert from "node:assert/strict";
import {openGymDatabase,createClient,registerVisit,getState} from "../server/database.mjs";
import {initSync,allocateAccessCode} from "../server/sync.mjs";
import {findClientByMemberCode} from "../app/member-code.mjs";

test("migración v1 asigna 4 dígitos una vez sin alterar identidades ni ingresos", () => {
  const db = openGymDatabase(":memory:");
  try {
    const client=createClient(db,{name:"Migracion",phone:"70000000"}).client;
    registerVisit(db,client.id);
    db.exec(`DROP TRIGGER access_code_required; DROP TRIGGER access_code_immutable;
      DROP INDEX clients_access_code_idx; ALTER TABLE clients DROP COLUMN access_code; DROP TABLE sync_access_codes;`);
    const before=db.prepare("SELECT * FROM clients").get();
    const activities=db.prepare("SELECT * FROM activities ORDER BY id").all();
    const memberships=db.prepare("SELECT * FROM memberships").all();
    initSync(db);
    const after=db.prepare("SELECT * FROM clients").get();
    for (const key of Object.keys(before)) assert.equal(after[key],before[key]);
    assert.match(after.access_code,/^[0-8]\d{3}$/);
    assert.deepEqual(db.prepare("SELECT * FROM activities ORDER BY id").all(),activities);
    assert.deepEqual(db.prepare("SELECT * FROM memberships").all(),memberships);
    initSync(db);
    assert.equal(getState(db).clients[0].accessCode,after.access_code);
  } finally {db.close();}
});

test("preserva ceros iniciales y rechaza codigo parcial, ID y codigo largo", () => {
  const clients=[{id:"uuid",accessCode:"0042",memberCode:"10000042"}];
  assert.equal(findClientByMemberCode(clients,"0042"),clients[0]);
  for(const value of ["42","042","10000042","uuid","00042","00a2",""]) assert.equal(findClientByMemberCode(clients,value),undefined);
  const db=openGymDatabase(":memory:");
  try {
    db.prepare("INSERT INTO sync_access_codes VALUES (?,?)").run("0042","legacy-id");
    assert.equal(allocateAccessCode(db,"legacy-id"),"0042");
    assert.throws(()=>db.prepare("INSERT INTO sync_access_codes VALUES (?,?)").run("0042","other-id"),/UNIQUE/);
    assert.throws(()=>db.prepare("INSERT INTO sync_access_codes VALUES (?,?)").run("42","other-id"),/CHECK/);
  } finally {db.close();}
});

test("al agotarse el rango no reutiliza códigos ni deja un cliente incompleto", () => {
  const db=openGymDatabase(":memory:");
  try {
    const insert=db.prepare("INSERT INTO sync_access_codes VALUES (?,?)");
    db.exec("BEGIN");
    for(let i=0;i<9000;i++) insert.run(String(i).padStart(4,"0"),`reserved-${i}`);
    db.exec("COMMIT");
    assert.throws(()=>createClient(db,{name:"Sin cupo",phone:"70000000"}),/agotaron/);
    for(const table of ["clients","memberships","activities","sync_member_codes"]) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n,0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sync_access_codes").get().n,9000);
    // Filling the web range must never allocate a code reserved for the kiosk.
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sync_access_codes WHERE code>='9000'").get().n,0);
  } finally {db.close();}
});
