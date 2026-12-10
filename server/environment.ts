import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { isIP } from 'node:net'
import { secretKey, type SecurityConfig } from './account-security.ts'

export async function value(name: string, env = process.env) {
  const direct = env[name]
  const path = env[name + '_FILE']
  if (direct && path) throw new Error('Configure only one source for ' + name + '.')
  return path ? (await readFile(resolve(path),'utf8')).trim() : direct
}
function httpsOrigin(input: string | undefined, name: string, httpAllowed: boolean) {
  if (!input) return
  const url = new URL(input)
  if (!(url.protocol === 'https:' || httpAllowed && url.protocol === 'http:') ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid ' + name + '.')
  return url.origin
}
export async function runtimeEnvironment(env = process.env) {
  const environment = env.APP_ENV ?? 'development'
  if (!['development','test','staging','production'].includes(environment)) throw new Error('Invalid APP_ENV.')
  const release = ['staging','production'].includes(environment)
  if (release && env.DEMO_MODE !== '0') throw new Error('Staging and production require DEMO_MODE=0.')
  const demo = env.DEMO_MODE !== '0'
  const host = env.HOST ?? '127.0.0.1'
  const port = Number(env.PORT ?? 4173)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.')
  const proxy = (env.TRUSTED_PROXY_CIDRS ?? '').split(',').map(item => item.trim()).filter(Boolean)
  if (proxy.some(item => {
    const [address,mask,...extra]=item.split('/')
    const kind=isIP(address)
    return !kind || extra.length || (mask!==undefined && (!/^\d+$/.test(mask) || Number(mask)<1 || Number(mask)>(kind===4?32:128)))
  })) {
    throw new Error('Use explicit trusted proxy addresses or CIDRs.')
  }
  const origin = httpsOrigin(env.APP_ORIGIN,'APP_ORIGIN',demo && !release)
  const publicOrigin = httpsOrigin(env.PUBLIC_ORIGIN,'PUBLIC_ORIGIN',demo && !release)
  const directTls = Boolean(env.TLS_CERT_FILE && env.TLS_KEY_FILE)
  if (Boolean(env.TLS_CERT_FILE) !== Boolean(env.TLS_KEY_FILE)) throw new Error('Configure a certificate and key together.')
  if (directTls && proxy.length) throw new Error('Select direct TLS or trusted TLS termination.')
  const secure = directTls || Boolean(proxy.length)
  if ((!['localhost','127.0.0.1','::1'].includes(host) || !demo || secure) && (!secure || !origin?.startsWith('https://'))) {
    throw new Error('A configured HTTPS origin and trusted transport are required.')
  }
  if (origin && secure !== origin.startsWith('https://')) throw new Error('APP_ORIGIN and transport must agree.')
  if (publicOrigin && (!origin || secure !== publicOrigin.startsWith('https://'))) throw new Error('PUBLIC_ORIGIN and transport must agree.')
  const database = await value('DATABASE_URL',env)
  if (release && !database) throw new Error('A dedicated managed PostgreSQL database is required.')
  if (database && demo) throw new Error('Demo mode uses an isolated embedded database.')
  if (release && env.DATA_DIR) throw new Error('Remove DATA_DIR when using the managed database.')
  const key = await value('AUTH_KEY',env)
  const enrollment = await value('OWNER_MFA_ENROLLMENT_TOKEN',env)
  if (enrollment && !/^[\w-]{43}$/.test(enrollment)) throw new Error('Use a 32-byte base64url enrollment token.')
  const emailTarget = env.AUTH_EMAIL_RELAY_URL
  const emailToken = await value('AUTH_EMAIL_RELAY_TOKEN',env)
  if (Boolean(emailTarget) !== Boolean(emailToken)) throw new Error('Configure the security email relay and its token together.')
  let security: SecurityConfig | undefined
  if (!demo) {
    if (!key || !origin) throw new Error('A non-demo instance requires AUTH_KEY and APP_ORIGIN.')
    let mail: SecurityConfig['mail']
    if (emailTarget) {
      const url = new URL(emailTarget)
      if (url.protocol !== 'https:' || url.hash || url.username || url.password) throw new Error('Invalid security relay URL.')
      mail = { endpoint:url,token:emailToken! }
    }
    security = { key:secretKey(key),origin,enrollment,mail }
  } else if (emailTarget) throw new Error('Security emails are disabled in demo mode.')
  const tls = directTls ? { cert:await readFile(env.TLS_CERT_FILE!),key:await readFile(env.TLS_KEY_FILE!) } : null
  return { environment,release,demo,host,port,origin,publicOrigin,secure,tls,proxy,database,security,
    ca: env.DATABASE_CA_FILE ? await readFile(env.DATABASE_CA_FILE,'utf8') : undefined }
}
