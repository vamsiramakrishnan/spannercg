// Apply the opt-in migration to both databases before starting the timer.
async function ddl(db,sql){
  const [op]=await db.updateSchema(sql)
  await op.promise()
}
module.exports=(catalog,graph)=>Promise.all([
  ddl(catalog,'ALTER TABLE repos ADD COLUMN segment_root STRING(64)'),
  ddl(graph,'CREATE TABLE pool_graph_segments (repo_id STRING(128) NOT NULL, digest STRING(64) NOT NULL, payload STRING(MAX) NOT NULL) PRIMARY KEY (repo_id, digest)')
])
