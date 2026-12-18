// The source rows and queue survive service restarts. Never replay commands during import.
export function outpostQueue(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS outpost_queue(
      id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, item TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS outpost_intel_insert AFTER INSERT ON aquila_intel BEGIN
      INSERT INTO outpost_queue(kind,item) VALUES ('intel',json_object(
        'dedup_hash',NEW.dedup_hash,'category',NEW.category,'title',NEW.title,
        'source_channel',NEW.source_channel,'url',NEW.url,'price_tag',NEW.price_tag,
        'verified_badge',NEW.verified_badge,'community_note',NEW.community_note,'created_at',NEW.created_at));
    END;
  `);
  const insert=db.prepare('INSERT INTO outpost_queue(kind,item) VALUES (?,?)');
  const log=db.prepare('INSERT INTO messages(external_id,source,role,content,created_at) VALUES(?,?,?,?,?) ON CONFLICT(external_id) DO NOTHING');
  return {
    record(externalId,role,text,task=false,at=new Date().toISOString()) {
      const source=role==='user'?'feishu':'zeus';
      return transaction(db,()=>{
        if (!log.run(externalId,source,role,text,at).changes) return false;
        insert.run('message',JSON.stringify({externalId,role,text,at,task}));
        return true;
      });
    },
    size:()=>db.prepare('SELECT count(*) n FROM outpost_queue').get().n,
    drain:()=>db.prepare('SELECT * FROM outpost_queue ORDER BY id LIMIT 40').all()
      .map(r=>({id:r.id,kind:r.kind,item:JSON.parse(r.item)})),
    ack(ids) {
      if(!Array.isArray(ids)||!ids.length||ids.length>40||ids.some(id=>!Number.isSafeInteger(id)||id<1)) throw Error('bad ids');
      return db.prepare('DELETE FROM outpost_queue WHERE id IN ('+ids.map(()=>'?').join(',')+')').run(...ids).changes;
    }
  };
}
function transaction(db,fn){
  db.exec('BEGIN IMMEDIATE');
  try { const result=fn(); db.exec('COMMIT'); return result; }
  catch(e){db.exec('ROLLBACK');throw e;}
}
export function mergeQueue(db,rows) {
  if(!Array.isArray(rows)||rows.length>40) throw Error('bad batch');
  return transaction(db,()=>rows.map(({id,kind,item:p})=>{
    if(!Number.isSafeInteger(id)||id<1) throw Error('bad row');
    if(kind==='message' && ['user','assistant'].includes(p.role) && p.externalId && p.text) {
      const user=p.role==='user';
      db.prepare('INSERT INTO messages(external_id,source,role,content,created_at) VALUES(?,?,?,?,?) ON CONFLICT(external_id) DO NOTHING')
        .run(p.externalId,user?'feishu':'zeus',p.role,p.text,p.at);
      if(user && p.task) db.prepare(`INSERT INTO tasks(id,title,prompt,source,target_realm,status,handoff_from,created_at,updated_at)
        VALUES(?,?,?,'feishu','mac','pending_review','outpost',?,?) ON CONFLICT(id) DO NOTHING`)
        .run('la:'+p.externalId,p.text.slice(0,80),p.text,p.at,p.at);
    } else if(kind==='intel' && p.dedup_hash && p.title) {
      db.prepare(`INSERT INTO aquila_intel(dedup_hash,category,title,source_channel,url,price_tag,verified_badge,community_note,created_at)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(dedup_hash) DO NOTHING`)
        .run(p.dedup_hash,p.category,p.title,p.source_channel,p.url,p.price_tag,p.verified_badge,p.community_note,p.created_at);
    } else throw Error('unknown record');
    return id;
  }));
}
