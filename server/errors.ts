import type { Role } from '../shared/domain.ts'
import type { Actor } from './db.ts'

export class ApiError extends Error {
  status: number
  code: string
  fields?: string[]

  constructor(status: number, code: string, fields?: string[]) {
    super(code)
    this.status = status
    this.code = code
    this.fields = fields
  }
}

export function requireRole(actor: Actor, ...roles: Role[]) {
  if (!roles.includes(actor.role)) throw new ApiError(403, 'forbidden')
}
