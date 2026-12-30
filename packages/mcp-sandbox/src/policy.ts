/** Which calls of a program wait for the user's yes. */
import type { UpstreamTool } from './upstream.js'

/**
 * By what a tool says of itself: not when it only reads, nor when it only adds something. One that says nothing may destroy
 * something: that is what MCP means by it. Adding isn't always harmless (a mail that is sent), so a server may have a list
 * of its own (`ask`).
 */
export const byLabel = ({ annotations }: UpstreamTool['tool']): boolean =>
  annotations?.readOnlyHint !== true && annotations?.destructiveHint !== false

/** `send_*` for all that begins like that. */
export const fits = (pattern: string, name: string): boolean => {
  const [start = '', ...rest] = pattern.split('*')
  if (!rest.length) return name === pattern
  const end = rest.pop()!
  if (!name.startsWith(start) || !name.endsWith(end) || name.length < start.length + end.length) return false
  let at = start.length
  for (const part of rest) {
    const found = name.indexOf(part, at)
    if (found < 0 || found + part.length > name.length - end.length) return false
    at = found + part.length
  }
  return true
}
