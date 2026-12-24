/** The shape the other language must have: the same keys, the same functions, any words. A missing key fails the type check. */
export type Words<T> = unknown extends T ? T
  : T extends string ? string
  : T extends (...a: infer A) => infer R ? (...a: A) => Words<R>
  : T extends readonly (infer U)[] ? readonly Words<U>[]
  : { [K in keyof T]: Words<T[K]> };
