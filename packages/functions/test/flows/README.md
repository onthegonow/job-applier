# Flows

Whole flows of the app, end to end, that any agent can run without a person and without a permission prompt.

```sh
bun run flows                        # every flow, four at a time
bun run flows --flow role-examples   # only this one; repeat --flow for more
bun run flows --list                 # the names, running nothing
bun run flows --json                 # one JSON result instead of lines
bun run flows --keep                 # keep the temporary folders and print where they are
bun run flows --jobs 1               # one at a time
```

A fresh checkout needs `bun install` and `bunx --bun pikku all` first. Each flow prints one line. A failed one adds the reason and its log, in `.pikku-runtime/flows/<name>.log`. The exit code is 0 only when every chosen flow passed, 1 when one failed and 2 for a wrong option.

## What runs

Each flow starts the real server in a process of its own, on a port and in temporary folders of its own. It makes the calls the app's pages make. A stand-in assistant ([assistant.ts](assistant.ts)) collects the app's tasks over the plugin's routes and answers them from fixtures.

**Verified** means that the end state was read back through the same API the pages use. A flow never asserts on the database, and a task that was answered proves nothing by itself.

A flow does not prove that a page renders, that a real assistant understands a prompt, or that a real site or mailbox behaves like the fixture.

## Add a flow

1. Read the header of [runner.ts](runner.ts). It explains everything a flow gets.
2. Copy [role-examples.ts](role-examples.ts) to a file for your flow. One file for each flow, and no `.test.` in its name.
3. Take the assistant's answers from `../lib/fixtures/areas/`. Put new ones in the file of their area.
4. Add the flow to [index.ts](index.ts).
5. Break one assertion to see it fail with a clear reason, then put it back.

Match a task by words of its prompt that say what is asked, such as the shape of its answer. A task without a fixture fails the flow and shows the end of its prompt.

## Safety

- Everything is invented: names, employers, addresses and texts. This repository is public.
- The runner refuses any address but its own on 127.0.0.1, the ports of the real apps (7104, 7204 and 7205), and any folder outside the temporary one. Never work around that.
- The server has no network. It starts no program except stand-ins that `prepare` made with `program()`, or Bun itself when `prepare` adds `process.execPath` to `programs`.
- Both assistants and a browser look installed, but the files are empty.
- No schedule runs by itself. Start the one you need with `schedule(name)`.
- The servers end when the runner does, even when it is killed. Only a runner killed with `SIGKILL` leaves its `job-applier-flow-*` folders in the temporary folder.
