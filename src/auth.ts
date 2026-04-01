// Bearer token validation middleware

export function validateAuth(req: Request): boolean {
  const auth = req.headers.get('Authorization')
  if (!auth?.startsWith('Bearer ')) return false
  const token = auth.slice(7)
  return token === process.env.TOKEN
}

export function requireAuth(req: Request): Response | null {
  if (!validateAuth(req)) {
    return Response.json({ error: 'Unauthorized', code: 401 }, { status: 401 })
  }
  return null
}
