// Demo persona: a fictional person with 28 accounts. All data is synthetic.
// Schema and rules: docs/semantics.md. Expected lockout sets: test/persona.test.ts.
// It holds names, methods and locations only, never a password or a code value.

CREATE (:Factor {id:'phone', name:'Phone', kind:'device', role:'phone', location:'carried'}),
       (:Factor {id:'laptop', name:'Laptop', kind:'device', role:'laptop', location:'carried'}),
       (:Factor {id:'sim', name:'Mobile number (SMS)', kind:'phone_number', location:'phone'}),
       (:Factor {id:'totp', name:'Authenticator app', kind:'authenticator', location:'phone'}),
       (:Factor {id:'passkey_phone', name:'Phone passkey', kind:'passkey', location:'phone'}),
       (:Factor {id:'passkey_laptop', name:'Laptop passkey', kind:'passkey', location:'laptop'}),
       (:Factor {id:'codes_mail', name:'Printed email backup codes', kind:'backup_codes', location:'home'}),
       (:Factor {id:'vault_kit', name:'Printed password manager emergency kit', kind:'backup_codes', location:'home'}),
       (:Factor {id:'work_key', name:'Work security key', kind:'hardware_key', location:'carried'}),
       (:Factor {id:'pw', name:'Memorised passwords', kind:'password', location:'memory'}),
       (:Factor {id:'parent', name:'Parent (trusted contact)', kind:'trusted_person', location:'person'});

CREATE (:Account {id:'mail', name:'Primary email', role:'primary_email'}),
       (:Account {id:'mail_backup', name:'Backup email'}),
       (:Account {id:'vault', name:'Password manager'}),
       (:Account {id:'cloud', name:'Cloud drive'}),
       (:Account {id:'photos', name:'Photo library'}),
       (:Account {id:'phone_id', name:'Phone platform account'}),
       (:Account {id:'carrier', name:'Mobile carrier'}),
       (:Account {id:'bank', name:'Bank'}),
       (:Account {id:'payments', name:'Payments app'}),
       (:Account {id:'card', name:'Credit card'}),
       (:Account {id:'invest', name:'Investments'}),
       (:Account {id:'tax', name:'Tax portal'}),
       (:Account {id:'gov_id', name:'Government document locker'}),
       (:Account {id:'health', name:'Health portal'}),
       (:Account {id:'insurance', name:'Insurance'}),
       (:Account {id:'shopping', name:'Online shopping'}),
       (:Account {id:'rides', name:'Ride booking'}),
       (:Account {id:'travel', name:'Travel bookings'}),
       (:Account {id:'social', name:'Social network'}),
       (:Account {id:'messenger', name:'Messaging app'}),
       (:Account {id:'forum', name:'Community forum'}),
       (:Account {id:'streaming', name:'Video streaming'}),
       (:Account {id:'music', name:'Music streaming'}),
       (:Account {id:'gaming', name:'Game store'}),
       (:Account {id:'code', name:'Code hosting'}),
       (:Account {id:'work_mail', name:'Work email'}),
       (:Account {id:'work_chat', name:'Work chat'}),
       (:Account {id:'university', name:'University portal'});

// Primary email and backup email: each can reset the other (the lockout cycle).
MATCH (a:Account {id:'mail'}), (pw:Factor {id:'pw'}), (totp:Factor {id:'totp'}), (sim:Factor {id:'sim'}),
      (codes:Factor {id:'codes_mail'}), (backup:Account {id:'mail_backup'})
CREATE (a)-[:HAS_PATH]->(p1:RecoveryPath {id:'mail.p1'}), (p1)-[:NEEDS]->(pw), (p1)-[:NEEDS]->(totp),
       (a)-[:HAS_PATH]->(p2:RecoveryPath {id:'mail.p2'}), (p2)-[:NEEDS]->(pw), (p2)-[:NEEDS]->(sim),
       (a)-[:HAS_PATH]->(:RecoveryPath {id:'mail.p3'})-[:NEEDS]->(codes),
       (a)-[:HAS_PATH]->(:RecoveryPath {id:'mail.p4'})-[:NEEDS]->(backup);

MATCH (a:Account {id:'mail_backup'}), (pw:Factor {id:'pw'}), (sim:Factor {id:'sim'}), (mail:Account {id:'mail'})
CREATE (a)-[:HAS_PATH]->(p1:RecoveryPath {id:'mail_backup.p1'}), (p1)-[:NEEDS]->(pw), (p1)-[:NEEDS]->(sim),
       (a)-[:HAS_PATH]->(:RecoveryPath {id:'mail_backup.p2'})-[:NEEDS]->(mail);

// Password manager and cloud drive: the second cycle, closed when both devices are gone.
MATCH (a:Account {id:'vault'}), (pw:Factor {id:'pw'}), (kp:Factor {id:'passkey_phone'}),
      (kl:Factor {id:'passkey_laptop'}), (kit:Factor {id:'vault_kit'}), (cloud:Account {id:'cloud'})
CREATE (a)-[:HAS_PATH]->(p1:RecoveryPath {id:'vault.p1'}), (p1)-[:NEEDS]->(pw), (p1)-[:NEEDS]->(kp),
       (a)-[:HAS_PATH]->(p2:RecoveryPath {id:'vault.p2'}), (p2)-[:NEEDS]->(pw), (p2)-[:NEEDS]->(kl),
       (a)-[:HAS_PATH]->(p3:RecoveryPath {id:'vault.p3'}), (p3)-[:NEEDS]->(pw), (p3)-[:NEEDS]->(kit),
       (a)-[:HAS_PATH]->(:RecoveryPath {id:'vault.p4'})-[:NEEDS]->(cloud);

MATCH (a:Account {id:'cloud'}), (vault:Account {id:'vault'}), (mail:Account {id:'mail'}), (sim:Factor {id:'sim'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'cloud.p1'})-[:NEEDS]->(vault),
       (a)-[:HAS_PATH]->(p2:RecoveryPath {id:'cloud.p2'}), (p2)-[:NEEDS]->(mail), (p2)-[:NEEDS]->(sim);

MATCH (a:Account {id:'photos'}), (cloud:Account {id:'cloud'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'photos.p1'})-[:NEEDS]->(cloud);

MATCH (a:Account {id:'phone_id'}), (pw:Factor {id:'pw'}), (sim:Factor {id:'sim'}),
      (laptop:Factor {id:'laptop'}), (phone:Factor {id:'phone'})
CREATE (a)-[:HAS_PATH]->(p1:RecoveryPath {id:'phone_id.p1'}), (p1)-[:NEEDS]->(pw), (p1)-[:NEEDS]->(sim),
       (a)-[:HAS_PATH]->(p2:RecoveryPath {id:'phone_id.p2'}), (p2)-[:NEEDS]->(pw), (p2)-[:NEEDS]->(laptop),
       (a)-[:HAS_PATH]->(p3:RecoveryPath {id:'phone_id.p3'}), (p3)-[:NEEDS]->(pw), (p3)-[:NEEDS]->(phone);

MATCH (a:Account {id:'carrier'}), (sim:Factor {id:'sim'}), (mail:Account {id:'mail'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'carrier.p1'})-[:NEEDS]->(sim),
       (a)-[:HAS_PATH]->(:RecoveryPath {id:'carrier.p2'})-[:NEEDS]->(mail);

// Money and government.
MATCH (a:Account {id:'bank'}), (pw:Factor {id:'pw'}), (sim:Factor {id:'sim'})
CREATE (a)-[:HAS_PATH]->(p:RecoveryPath {id:'bank.p1'}), (p)-[:NEEDS]->(pw), (p)-[:NEEDS]->(sim);

MATCH (a:Account {id:'payments'}), (bank:Account {id:'bank'}), (sim:Factor {id:'sim'})
CREATE (a)-[:HAS_PATH]->(p:RecoveryPath {id:'payments.p1'}), (p)-[:NEEDS]->(bank), (p)-[:NEEDS]->(sim);

MATCH (a:Account {id:'card'}), (bank:Account {id:'bank'}), (mail:Account {id:'mail'}), (sim:Factor {id:'sim'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'card.p1'})-[:NEEDS]->(bank),
       (a)-[:HAS_PATH]->(p2:RecoveryPath {id:'card.p2'}), (p2)-[:NEEDS]->(mail), (p2)-[:NEEDS]->(sim);

MATCH (a:Account {id:'invest'}), (bank:Account {id:'bank'}), (mail:Account {id:'mail'}), (totp:Factor {id:'totp'})
CREATE (a)-[:HAS_PATH]->(p1:RecoveryPath {id:'invest.p1'}), (p1)-[:NEEDS]->(mail), (p1)-[:NEEDS]->(totp),
       (a)-[:HAS_PATH]->(p2:RecoveryPath {id:'invest.p2'}), (p2)-[:NEEDS]->(bank), (p2)-[:NEEDS]->(mail);

MATCH (a:Account {id:'tax'}), (sim:Factor {id:'sim'}), (bank:Account {id:'bank'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'tax.p1'})-[:NEEDS]->(sim),
       (a)-[:HAS_PATH]->(:RecoveryPath {id:'tax.p2'})-[:NEEDS]->(bank);

MATCH (a:Account {id:'gov_id'}), (sim:Factor {id:'sim'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'gov_id.p1'})-[:NEEDS]->(sim);

MATCH (a:Account {id:'health'}), (gov:Account {id:'gov_id'}), (pw:Factor {id:'pw'}), (parent:Factor {id:'parent'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'health.p1'})-[:NEEDS]->(gov),
       (a)-[:HAS_PATH]->(p2:RecoveryPath {id:'health.p2'}), (p2)-[:NEEDS]->(pw), (p2)-[:NEEDS]->(parent);

MATCH (a:Account {id:'insurance'}), (mail:Account {id:'mail'}), (sim:Factor {id:'sim'})
CREATE (a)-[:HAS_PATH]->(p:RecoveryPath {id:'insurance.p1'}), (p)-[:NEEDS]->(mail), (p)-[:NEEDS]->(sim);

// Everyday accounts.
MATCH (a:Account {id:'shopping'}), (mail:Account {id:'mail'}), (sim:Factor {id:'sim'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'shopping.p1'})-[:NEEDS]->(mail),
       (a)-[:HAS_PATH]->(:RecoveryPath {id:'shopping.p2'})-[:NEEDS]->(sim);

MATCH (a:Account {id:'rides'}), (sim:Factor {id:'sim'}), (mail:Account {id:'mail'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'rides.p1'})-[:NEEDS]->(sim),
       (a)-[:HAS_PATH]->(:RecoveryPath {id:'rides.p2'})-[:NEEDS]->(mail);

MATCH (a:Account {id:'travel'}), (mail:Account {id:'mail'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'travel.p1'})-[:NEEDS]->(mail);

MATCH (a:Account {id:'social'}), (mail:Account {id:'mail'}), (sim:Factor {id:'sim'}),
      (pw:Factor {id:'pw'}), (totp:Factor {id:'totp'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'social.p1'})-[:NEEDS]->(mail),
       (a)-[:HAS_PATH]->(:RecoveryPath {id:'social.p2'})-[:NEEDS]->(sim),
       (a)-[:HAS_PATH]->(p3:RecoveryPath {id:'social.p3'}), (p3)-[:NEEDS]->(pw), (p3)-[:NEEDS]->(totp);

MATCH (a:Account {id:'messenger'}), (sim:Factor {id:'sim'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'messenger.p1'})-[:NEEDS]->(sim);

MATCH (a:Account {id:'forum'}), (backup:Account {id:'mail_backup'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'forum.p1'})-[:NEEDS]->(backup);

MATCH (a:Account {id:'streaming'}), (mail:Account {id:'mail'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'streaming.p1'})-[:NEEDS]->(mail);

MATCH (a:Account {id:'music'}), (social:Account {id:'social'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'music.p1'})-[:NEEDS]->(social);

MATCH (a:Account {id:'gaming'}), (mail:Account {id:'mail'}), (pw:Factor {id:'pw'})
CREATE (a)-[:HAS_PATH]->(p:RecoveryPath {id:'gaming.p1'}), (p)-[:NEEDS]->(mail), (p)-[:NEEDS]->(pw);

// Work and study.
MATCH (a:Account {id:'code'}), (pw:Factor {id:'pw'}), (totp:Factor {id:'totp'}),
      (kl:Factor {id:'passkey_laptop'}), (mail:Account {id:'mail'})
CREATE (a)-[:HAS_PATH]->(p1:RecoveryPath {id:'code.p1'}), (p1)-[:NEEDS]->(pw), (p1)-[:NEEDS]->(totp),
       (a)-[:HAS_PATH]->(p2:RecoveryPath {id:'code.p2'}), (p2)-[:NEEDS]->(pw), (p2)-[:NEEDS]->(kl),
       (a)-[:HAS_PATH]->(p3:RecoveryPath {id:'code.p3'}), (p3)-[:NEEDS]->(mail), (p3)-[:NEEDS]->(totp);

MATCH (a:Account {id:'work_mail'}), (pw:Factor {id:'pw'}), (key:Factor {id:'work_key'}), (totp:Factor {id:'totp'})
CREATE (a)-[:HAS_PATH]->(p1:RecoveryPath {id:'work_mail.p1'}), (p1)-[:NEEDS]->(pw), (p1)-[:NEEDS]->(key),
       (a)-[:HAS_PATH]->(p2:RecoveryPath {id:'work_mail.p2'}), (p2)-[:NEEDS]->(pw), (p2)-[:NEEDS]->(totp);

MATCH (a:Account {id:'work_chat'}), (work:Account {id:'work_mail'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'work_chat.p1'})-[:NEEDS]->(work);

MATCH (a:Account {id:'university'}), (backup:Account {id:'mail_backup'}), (pw:Factor {id:'pw'}),
      (laptop:Factor {id:'laptop'})
CREATE (a)-[:HAS_PATH]->(:RecoveryPath {id:'university.p1'})-[:NEEDS]->(backup),
       (a)-[:HAS_PATH]->(p2:RecoveryPath {id:'university.p2'}), (p2)-[:NEEDS]->(pw), (p2)-[:NEEDS]->(laptop);
