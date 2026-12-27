import { db, tx, one } from '../lib/common.ts'
import { addProject, submit } from '../lib/state.ts'
import { revisions } from '../lib/source.ts'
await tx(async (c) => {
  await c.query(
    "INSERT INTO organizations VALUES('north','Northstar'),('south','Southwind') ON CONFLICT DO NOTHING"
  )
  await c.query(
    "INSERT INTO members(id,org,name,role) VALUES('owner','north','Kai Reed','owner'),('dev','north','Sam Lee','maintainer'),('viewer','north','Alex Chen','viewer'),('guest','south','Ira Shah','owner') ON CONFLICT DO NOTHING"
  )
  await addProject(c, 'orbit-api', 'north', 'owner', 'northstar/orbit-api')
  await addProject(c, 'atlas', 'south', 'guest', 'southwind/atlas')
  if (process.env.LOAD_FIXTURES === '1')
    for (let i = 0; i < 10; i++) await addProject(c, 'bench-' + i, 'north', 'owner', 'northstar/bench-' + i)
  if (!(await one(c, "select 1 from releases where env='orbit-api-production'")))
    await submit(
      c,
      { org: 'north', id: 'owner', role: 'owner' },
      { env: 'orbit-api-production', sha: revisions[0].sha, approve: true },
      'seed-release'
    )
})
await db.end()
