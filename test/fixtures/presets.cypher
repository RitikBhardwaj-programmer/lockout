// Preset fixture: a small persona with roles and locations for the three presets.
// Expectations: PRESET_* in test/fixtures/expected.ts.
CREATE (:Factor {id:'phone', name:'Phone', kind:'device', role:'phone', location:'carried'}),
       (:Factor {id:'laptop', name:'Laptop', kind:'device', role:'laptop', location:'carried'}),
       (:Factor {id:'sim', name:'Phone number', kind:'phone_number', location:'phone'}),
       (:Factor {id:'totp', name:'Authenticator app', kind:'authenticator', location:'phone'}),
       (:Factor {id:'passkey_laptop', name:'Laptop passkey', kind:'passkey', location:'laptop'}),
       (:Factor {id:'codes_home', name:'Printed codes', kind:'backup_codes', location:'home'}),
       (:Factor {id:'yubikey', name:'Hardware key', kind:'hardware_key', location:'carried'}),
       (:Factor {id:'pw', name:'Memorised passwords', kind:'password', location:'memory'}),
       (:Factor {id:'friend', name:'Trusted friend', kind:'trusted_person', location:'person'});

MATCH (pw:Factor {id:'pw'}), (totp:Factor {id:'totp'}), (sim:Factor {id:'sim'}), (codes:Factor {id:'codes_home'})
CREATE (e:Account {id:'email', name:'Email', role:'primary_email'}),
       (e)-[:HAS_PATH]->(p1:RecoveryPath {id:'email.p1'}), (p1)-[:NEEDS]->(pw), (p1)-[:NEEDS]->(totp),
       (e)-[:HAS_PATH]->(p2:RecoveryPath {id:'email.p2'}), (p2)-[:NEEDS]->(pw), (p2)-[:NEEDS]->(sim),
       (e)-[:HAS_PATH]->(:RecoveryPath {id:'email.p3'})-[:NEEDS]->(codes);

MATCH (pw:Factor {id:'pw'}), (sim:Factor {id:'sim'})
CREATE (b:Account {id:'bank', name:'Bank'})-[:HAS_PATH]->(p:RecoveryPath {id:'bank.p1'}),
       (p)-[:NEEDS]->(pw), (p)-[:NEEDS]->(sim);

MATCH (e:Account {id:'email'}), (pk:Factor {id:'passkey_laptop'}), (yk:Factor {id:'yubikey'})
CREATE (c:Account {id:'cloud', name:'Cloud'}),
       (c)-[:HAS_PATH]->(p1:RecoveryPath {id:'cloud.p1'}), (p1)-[:NEEDS]->(e), (p1)-[:NEEDS]->(pk),
       (c)-[:HAS_PATH]->(:RecoveryPath {id:'cloud.p2'})-[:NEEDS]->(yk);

MATCH (e:Account {id:'email'})
CREATE (:Account {id:'social', name:'Social'})-[:HAS_PATH]->(:RecoveryPath {id:'social.p1'})-[:NEEDS]->(e);

MATCH (pw:Factor {id:'pw'}), (laptop:Factor {id:'laptop'})
CREATE (w:Account {id:'work', name:'Work'})-[:HAS_PATH]->(p:RecoveryPath {id:'work.p1'}),
       (p)-[:NEEDS]->(pw), (p)-[:NEEDS]->(laptop);

MATCH (sim:Factor {id:'sim'}), (phone:Factor {id:'phone'})
CREATE (c:Account {id:'chat', name:'Chat'}),
       (c)-[:HAS_PATH]->(:RecoveryPath {id:'chat.p1'})-[:NEEDS]->(sim),
       (c)-[:HAS_PATH]->(:RecoveryPath {id:'chat.p2'})-[:NEEDS]->(phone);

MATCH (c:Account {id:'cloud'})
CREATE (:Account {id:'photos', name:'Photos'})-[:HAS_PATH]->(:RecoveryPath {id:'photos.p1'})-[:NEEDS]->(c);

MATCH (pw:Factor {id:'pw'}), (laptop:Factor {id:'laptop'}), (yk:Factor {id:'yubikey'})
CREATE (v:Account {id:'vault', name:'Password vault'}),
       (v)-[:HAS_PATH]->(p1:RecoveryPath {id:'vault.p1'}), (p1)-[:NEEDS]->(pw), (p1)-[:NEEDS]->(laptop),
       (v)-[:HAS_PATH]->(p2:RecoveryPath {id:'vault.p2'}), (p2)-[:NEEDS]->(pw), (p2)-[:NEEDS]->(yk);
