// Minimal shims so the tests compile with no type packages
// installed. The real @types/node is declared in devDependencies
// for editors; these declarations cover only what the tests use.
declare module "node:test" {
  const test: (name: string, fn: () => void | Promise<void>) => void;
  export default test;
}

declare module "node:assert/strict" {
  const assert: {
    equal(actual: unknown, expected: unknown, message?: string): void;
    deepEqual(actual: unknown, expected: unknown, message?: string): void;
    ok(value: unknown, message?: string): void;
    match(value: string, pattern: RegExp, message?: string): void;
    rejects(
      promise: Promise<unknown>,
      error: (new (...args: never[]) => Error) | ((error: unknown) => boolean),
      message?: string,
    ): Promise<void>;
  };
  export default assert;
}
