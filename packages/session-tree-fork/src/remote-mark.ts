/**
 * `@Remote` without decorator syntax.
 *
 * The harness's `Remote` decorator is a plain function `(method, context)` that
 * reads `context.name` and registers one initializer through
 * `context.addInitializer`; the initializer runs with the service *instance* as
 * `this` and writes the method's marker onto `Object.getPrototypeOf(this)`
 * (`dsh-typert-protocol` 0.2.2-rc.5, `addMarkerInitializer`). The Gateway's
 * source-mode discovery then reads those markers with `remoteMethods(service)`.
 *
 * Node 24 cannot parse TC39 decorator syntax, and neither tsdown 0.23 nor
 * rolldown's transform lowers it (verified: the built `lib/` kept `@Remote`
 * verbatim and failed to load). Calling `Remote` with a hand-built context from
 * the constructor performs the identical registration with no syntax the
 * runtime cannot compile. `remoteMarked` returns the class after marking, so a
 * service writes `const Marked = remoteMarked(Foo, 'fork', 'tree')`.
 *
 * Keep this file free of decorator syntax and of harness runtime imports
 * beyond `Remote` itself.
 */

import { Remote } from '@deepseek-ai/dsh-typert-protocol'

type Constructor<T = object> = new (...args: never[]) => T
type RemoteMethod = (...args: never[]) => unknown

/**
 * Mark public instance methods of `Service` as direct Remote invocations, with
 * the exact effect the `@Remote` decorator has on each one.
 *
 * @param Service - a class whose prototype owns every named method.
 * @param methods - public instance method names; each must exist on the prototype.
 * @returns the same class, for `export default remoteMarked(...)`.
 */
export function remoteMarked<T extends Constructor>(Service: T, ...methods: readonly string[]): T {
  for (const name of methods) {
    const method = (Service.prototype as Record<string, unknown>)[name]
    if (typeof method !== 'function') {
      throw new TypeError(`remoteMarked: "${name}" is not a method on ${Service.name}`)
    }
    Remote(
      method as RemoteMethod,
      {
        private: false,
        static: false,
        name,
        addInitializer(this: unknown, initializer: (this: unknown) => void) {
          // The decorator runtime calls this with the instance once constructed.
          // We cannot know the instance yet, so the initializer is queued on the
          // prototype and the constructor body runs it — see `runInitializers`.
          const pending = pendingOf(Service.prototype)
          pending.push(initializer)
        },
      } as never,
    )
  }
  return Service
}

/**
 * Run every initializer `remoteMarked` queued for `instance`'s class. Call
 * this once from the service constructor, after `super(...)`.
 */
export function runRemoteInitializers(instance: object): void {
  const prototype = Object.getPrototypeOf(instance) as object | null
  if (prototype === null) return
  for (const initializer of pendingOf(prototype)) initializer.call(instance)
}

const PENDING = '@modenicheng/dsh-session-tree-fork/remote-initializers'

function pendingOf(prototype: object): Array<(this: unknown) => void> {
  const record = prototype as Record<string, unknown>
  const existing = record[PENDING]
  if (Array.isArray(existing)) return existing as Array<(this: unknown) => void>
  const created: Array<(this: unknown) => void> = []
  Object.defineProperty(prototype, PENDING, { value: created, configurable: true })
  return created
}
