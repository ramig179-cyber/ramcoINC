import { randomUUID } from 'node:crypto'
import type { RequestHandler } from 'express'
import { one } from './db.ts'
import type { Database } from './db.ts'

export function log(event: string, fields: Record<string,string | number | boolean | null> = {}, level = 'info') {
  console[level === 'error' ? 'error' : 'info'](JSON.stringify({ time: new Date().toISOString(), level, event, ...fields }))
}
export const requestMetrics: RequestHandler = (req, res, next) => {
  const id = randomUUID()
  const start = performance.now()
  res.setHeader('X-Request-Id',id)
  res.once('finish', () => {
    const duration = Math.round(performance.now()-start)
    if (res.statusCode >= 500 || duration >= 2_000) log('http_request',{
      request_id:id,method:req.method,status:res.statusCode,duration_ms:duration,
      route: typeof req.route?.path === 'string' ? req.route.path : 'unmatched',
    },res.statusCode >= 500 ? 'error' : 'info')
  })
  next()
}
export async function readiness(db: Database) {
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([db.query('SELECT 1'),new Promise((_,reject) => { deadline=setTimeout(() => reject(new Error('health timeout')), 1750) })])
    return true
  } catch { return false } finally { if (deadline) clearTimeout(deadline) }
}
export async function monitoredJob(db: Database,name: string,interval: number,job: () => Promise<unknown>) {
  await db.query('INSERT INTO launch_job_health(name) VALUES ($1) ON CONFLICT DO NOTHING',[name])
  const state = await one<{ failures: number }>(db,`SELECT failures FROM launch_job_health WHERE name=$1 AND next_attempt<=now()`,[name])
  if (!state) return
  try {
    await job()
    await db.query('UPDATE launch_job_health SET failures=0,last_success=now(),next_attempt=now()+make_interval(secs=>$2) WHERE name=$1',[name,interval])
  } catch {
    const failures=state.failures+1
    await db.query('UPDATE launch_job_health SET failures=$2,next_attempt=now()+make_interval(secs=>$3) WHERE name=$1',
      [name,failures,Math.min(900,5 * 2 ** Math.min(failures,8))])
    log('job_failed',{ job:name,failures },'error')
  }
}
