// Lets `node --test` run the app's TypeScript modules directly (Node strips the types).
// The app imports siblings without an extension ('./poseMath'), as Vite allows;
// this hook retries such imports with '.ts'. No test framework or bundler needed.
import { register } from 'node:module'

register(
  'data:text/javascript,' +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context)
  } catch (err) {
    if (specifier.startsWith('.') && !/\\.[cm]?[jt]sx?$/.test(specifier)) return next(specifier + '.ts', context)
    throw err
  }
}`),
  import.meta.url
)
