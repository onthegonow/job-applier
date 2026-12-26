// The one part of `bun:ffi` used here. The project has no Bun types.
declare module 'bun:ffi' {
  export function dlopen(
    path: string,
    symbols: { flock: { args: ['i32', 'i32']; returns: 'i32' } },
  ): { symbols: { flock(file: number, operation: number): number } }
}
