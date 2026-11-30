// Advisor and break-glass fixture, small enough to work by hand.
// Expectations: test/fixtures/advisor-expected.ts.
CREATE (:Factor {id:'pw', name:'Memorised password', kind:'password', location:'memory'}),
       (:Factor {id:'sim', name:'Phone number', kind:'phone_number', location:'phone'}),
       (:Factor {id:'codes', name:'Printed codes', kind:'backup_codes', location:'home'});

CREATE (:Account {id:'mail', name:'Mail', role:'primary_email'}),
       (:Account {id:'alt', name:'Alt mail'}),
       (:Account {id:'shop', name:'Shop'}),
       (:Account {id:'bank', name:'Bank'}),
       (:Account {id:'card', name:'Card'}),
       (:Account {id:'tax', name:'Tax'}),
       (:Account {id:'wall', name:'Wallet'}),
       (:Account {id:'orphan', name:'Orphan'});

// mail: pw AND sim, OR codes, OR alt. alt: mail. So mail and alt can lock each other.
MATCH (m:Account {id:'mail'}), (alt:Account {id:'alt'}), (pw:Factor {id:'pw'}), (sim:Factor {id:'sim'}),
      (codes:Factor {id:'codes'})
CREATE (m)-[:HAS_PATH]->(p1:RecoveryPath {id:'mail.p1'}), (p1)-[:NEEDS]->(pw), (p1)-[:NEEDS]->(sim),
       (m)-[:HAS_PATH]->(:RecoveryPath {id:'mail.p2'})-[:NEEDS]->(codes),
       (m)-[:HAS_PATH]->(:RecoveryPath {id:'mail.p3'})-[:NEEDS]->(alt),
       (alt)-[:HAS_PATH]->(:RecoveryPath {id:'alt.p1'})-[:NEEDS]->(m);

MATCH (m:Account {id:'mail'}), (s:Account {id:'shop'})
CREATE (s)-[:HAS_PATH]->(:RecoveryPath {id:'shop.p1'})-[:NEEDS]->(m);

MATCH (b:Account {id:'bank'}), (pw:Factor {id:'pw'}), (sim:Factor {id:'sim'})
CREATE (b)-[:HAS_PATH]->(p:RecoveryPath {id:'bank.p1'}), (p)-[:NEEDS]->(pw), (p)-[:NEEDS]->(sim);

MATCH (c:Account {id:'card'}), (b:Account {id:'bank'})
CREATE (c)-[:HAS_PATH]->(:RecoveryPath {id:'card.p1'})-[:NEEDS]->(b);

MATCH (t:Account {id:'tax'}), (b:Account {id:'bank'}), (m:Account {id:'mail'})
CREATE (t)-[:HAS_PATH]->(p:RecoveryPath {id:'tax.p1'}), (p)-[:NEEDS]->(b), (p)-[:NEEDS]->(m);

MATCH (w:Account {id:'wall'}), (pw:Factor {id:'pw'})
CREATE (w)-[:HAS_PATH]->(:RecoveryPath {id:'wall.p1'})-[:NEEDS]->(pw);
