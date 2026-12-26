On install or first launch, run `bun run lead status` in the repository. If unbound, ask “Which agent thread should be designated as the Job Applier Lead?” Follow INBOX-WORKFLOW.md to attach and verify the heartbeat or repair stale delivery.

# Frontend rules

**Use shared shadcn/ui components for every control. Never hand-roll widgets.**

- Import from `@project/blocks/ui/*`. Extend variants in `packages/blocks/src/ui`. Add missing components from `apps/app` with `npx shadcn@latest add <name>`.
- Use TanStack for routing, data and table behavior. Keep plain markup noninteractive. Use `Button asChild` for links and label icon controls.
- Use theme tokens and flow-relative layout. Edit presets in `packages/theme/themes`. Leave generated CSS untouched.
- Use `m.*()` for UI strings and `asI18n()` for external text.

## Checks before you stop

Run `pikku all`, `bun run lint`, `(cd apps/app && bun run tsc && bun run lint)`, `pikku i18n list` and `pikku validate`. Fix failures and missing translations. Never bypass lint or the [control audit](apps/app/test/controls.test.mjs). Verify changed interactions, keyboard access and focus in the app.

## Development

- Follow [local setup](README.md#run-locally). Keep Bun’s hoisted linker. After adding a service, regenerate and commit any new SQLite migrations. Restart dev after adding functions.
- Add routes in `apps/app/src/routes`. Parent layouts must render `<Outlet />`. Top navigation lives in `AppShell.tsx` and application steps in `components/layout/nav.tsx`.
- Export function schemas as named constants (PKU489). When renaming a virtual user, update its definition, `pikku.config.json` and scenario references together. Scoped RPCs require explicit role grants.
