// The two parts of `bun:ffi` used here. The project has no Bun types.
declare module 'bun:ffi' {
  export function dlopen(
    path: string,
    symbols: { flock: { args: ['i32', 'i32']; returns: 'i32' } },
  ): { symbols: { flock(file: number, operation: number): number } }
  export function dlopen(
    path: string,
    symbols: { clock_gettime_nsec_np: { args: ['i32']; returns: 'u64' } },
  ): { symbols: { clock_gettime_nsec_np(clock: number): number | bigint } }
}
