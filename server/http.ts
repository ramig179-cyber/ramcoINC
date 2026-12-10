import type { Request, Response } from 'express'
import type { ZodType } from 'zod'
import type { Account } from '../shared/domain.ts'
import { id } from '../shared/domain.ts'
import { ApiError } from './errors.ts'

export type Endpoint = (req: Request, res: Response, actor: Account) => Promise<unknown>
export type Authenticate = (handler: Endpoint) => (req: Request, res: Response) => Promise<void>

export function validate<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new ApiError(400, 'invalid_fields', result.error.issues.map(issue => issue.path.join('.')))
  return result.data
}

export const param = (req: Request, key = 'id') => validate(id, req.params[key])
