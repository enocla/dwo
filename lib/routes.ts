import type { Handler } from './context.ts'
import { handlers as crowdmark } from './crowdmark/routes.ts'
import { handlers as learn } from './learn/routes.ts'
import { find, type RouteName } from './route-table.ts'

const handlers: Record<RouteName, Handler> = { ...learn, ...crowdmark }

export function match(method: string, path: string) {
  const found = find(method, path)
  if (!found || 'allow' in found) return found
  return { ...found, handler: handlers[found.name] }
}
