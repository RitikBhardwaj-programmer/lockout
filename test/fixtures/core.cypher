// Stage 2 core fixture. Each block is one hand-checked case; expectations are in
// test/fixtures/expected.ts. Factor ids and account ids may repeat on purpose
// (clash case): the engine must tell them apart by label, not by id.
CREATE (:Factor {id:'f1', name:'Factor 1', kind:'password', location:'memory'}),
       (:Factor {id:'f2', name:'Factor 2', kind:'authenticator', location:'phone'}),
       (:Factor {id:'f3', name:'Factor 3', kind:'backup_codes', location:'home'}),
       (:Factor {id:'fx', name:'Factor X', kind:'hardware_key', location:'carried'});

// C1 single: one path, one factor.
MATCH (f1:Factor {id:'f1'})
CREATE (:Account {id:'single', name:'Single'})-[:HAS_PATH]->(:RecoveryPath {id:'single.p1'})-[:NEEDS]->(f1);

// C2 AND: one path needs f1 and f2.
MATCH (f1:Factor {id:'f1'}), (f2:Factor {id:'f2'})
CREATE (:Account {id:'and', name:'And'})-[:HAS_PATH]->(p:RecoveryPath {id:'and.p1'}),
       (p)-[:NEEDS]->(f1), (p)-[:NEEDS]->(f2);

// C3 OR: two paths, f1 or f2.
MATCH (f1:Factor {id:'f1'}), (f2:Factor {id:'f2'})
CREATE (a:Account {id:'or', name:'Or'}),
       (a)-[:HAS_PATH]->(:RecoveryPath {id:'or.p1'})-[:NEEDS]->(f1),
       (a)-[:HAS_PATH]->(:RecoveryPath {id:'or.p2'})-[:NEEDS]->(f2);

// C4 recursive chain: chainA <- f1; chainB <- chainA; chainC <- chainB AND f2.
MATCH (f1:Factor {id:'f1'}), (f2:Factor {id:'f2'})
CREATE (a:Account {id:'chainA', name:'Chain A'}), (b:Account {id:'chainB', name:'Chain B'}),
       (c:Account {id:'chainC', name:'Chain C'}),
       (a)-[:HAS_PATH]->(:RecoveryPath {id:'chainA.p1'})-[:NEEDS]->(f1),
       (b)-[:HAS_PATH]->(:RecoveryPath {id:'chainB.p1'})-[:NEEDS]->(a),
       (c)-[:HAS_PATH]->(pc:RecoveryPath {id:'chainC.p1'}), (pc)-[:NEEDS]->(b), (pc)-[:NEEDS]->(f2);

// C5 closed cycle: cycA and cycB recover only through each other. Never recoverable.
CREATE (a:Account {id:'cycA', name:'Cycle A'}), (b:Account {id:'cycB', name:'Cycle B'}),
       (a)-[:HAS_PATH]->(:RecoveryPath {id:'cycA.p1'})-[:NEEDS]->(b),
       (b)-[:HAS_PATH]->(:RecoveryPath {id:'cycB.p1'})-[:NEEDS]->(a);

// C6 cycle with an entry: ringA <- ringB OR f3; ringB <- ringA.
MATCH (f3:Factor {id:'f3'})
CREATE (a:Account {id:'ringA', name:'Ring A'}), (b:Account {id:'ringB', name:'Ring B'}),
       (a)-[:HAS_PATH]->(:RecoveryPath {id:'ringA.p1'})-[:NEEDS]->(b),
       (a)-[:HAS_PATH]->(:RecoveryPath {id:'ringA.p2'})-[:NEEDS]->(f3),
       (b)-[:HAS_PATH]->(:RecoveryPath {id:'ringB.p1'})-[:NEEDS]->(a);

// C7 no path at all.
CREATE (:Account {id:'nopath', name:'No path'});

// C8 a path with no needs. Decision: it never opens (no false comfort).
CREATE (:Account {id:'emptypath', name:'Empty path'})-[:HAS_PATH]->(:RecoveryPath {id:'emptypath.p1'});

// C9 self loop: selfie needs itself only; selfie2 needs itself OR f1.
MATCH (f1:Factor {id:'f1'})
CREATE (s:Account {id:'selfie', name:'Selfie'}),
       (s)-[:HAS_PATH]->(:RecoveryPath {id:'selfie.p1'})-[:NEEDS]->(s),
       (t:Account {id:'selfie2', name:'Selfie 2'}),
       (t)-[:HAS_PATH]->(:RecoveryPath {id:'selfie2.p1'})-[:NEEDS]->(t),
       (t)-[:HAS_PATH]->(:RecoveryPath {id:'selfie2.p2'})-[:NEEDS]->(f1);

// C10 diamond: top <- f3; left, right <- top; bottom <- left AND right.
MATCH (f3:Factor {id:'f3'})
CREATE (t:Account {id:'top', name:'Top'}), (l:Account {id:'left', name:'Left'}),
       (r:Account {id:'right', name:'Right'}), (b:Account {id:'bottom', name:'Bottom'}),
       (t)-[:HAS_PATH]->(:RecoveryPath {id:'top.p1'})-[:NEEDS]->(f3),
       (l)-[:HAS_PATH]->(:RecoveryPath {id:'left.p1'})-[:NEEDS]->(t),
       (r)-[:HAS_PATH]->(:RecoveryPath {id:'right.p1'})-[:NEEDS]->(t),
       (b)-[:HAS_PATH]->(pb:RecoveryPath {id:'bottom.p1'}), (pb)-[:NEEDS]->(l), (pb)-[:NEEDS]->(r);

// C11 cycle also blocked by a factor: blkA <- blkB AND fx; blkB <- blkA.
// It is a lockout cycle while fx is there, and not one when fx is lost.
MATCH (fx:Factor {id:'fx'})
CREATE (a:Account {id:'blkA', name:'Blocked A'}), (b:Account {id:'blkB', name:'Blocked B'}),
       (a)-[:HAS_PATH]->(pa:RecoveryPath {id:'blkA.p1'}), (pa)-[:NEEDS]->(b), (pa)-[:NEEDS]->(fx),
       (b)-[:HAS_PATH]->(:RecoveryPath {id:'blkB.p1'})-[:NEEDS]->(a);

// C12 takeover: mail <- f1 (role primary_email). bank <- mail. shop <- mail OR f2.
// safe <- mail AND f1. An attacker who holds only mail reaches bank and shop.
MATCH (f1:Factor {id:'f1'}), (f2:Factor {id:'f2'})
CREATE (m:Account {id:'mail', name:'Mail', role:'primary_email'}),
       (k:Account {id:'bank', name:'Bank'}), (s:Account {id:'shop', name:'Shop'}),
       (v:Account {id:'safe', name:'Safe'}),
       (m)-[:HAS_PATH]->(:RecoveryPath {id:'mail.p1'})-[:NEEDS]->(f1),
       (k)-[:HAS_PATH]->(:RecoveryPath {id:'bank.p1'})-[:NEEDS]->(m),
       (s)-[:HAS_PATH]->(:RecoveryPath {id:'shop.p1'})-[:NEEDS]->(m),
       (s)-[:HAS_PATH]->(:RecoveryPath {id:'shop.p2'})-[:NEEDS]->(f2),
       (v)-[:HAS_PATH]->(pv:RecoveryPath {id:'safe.p1'}), (pv)-[:NEEDS]->(m), (pv)-[:NEEDS]->(f1);

// C13 id clash: an account named 'f2' exists and is never recoverable. clash
// needs the FACTOR f2, so it opens; clash2 needs the ACCOUNT f2, so it never does.
MATCH (f2:Factor {id:'f2'})
CREATE (g:Account {id:'f2', name:'Ghost f2'}),
       (c:Account {id:'clash', name:'Clash'}),
       (c)-[:HAS_PATH]->(:RecoveryPath {id:'clash.p1'})-[:NEEDS]->(f2),
       (d:Account {id:'clash2', name:'Clash 2'}),
       (d)-[:HAS_PATH]->(:RecoveryPath {id:'clash2.p1'})-[:NEEDS]->(g);
