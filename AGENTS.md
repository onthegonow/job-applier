# Frontend rules

**Build every screen with shadcn/ui. Never hand-roll a control.** This applies to every route, modal, table cell, editor, error state and future feature. Import shared components from `@project/blocks/ui/*`. The source of truth is `packages/blocks/src/ui`.

Our standard shadcn/ui setup uses the New York style, Tailwind CSS v4 for styling and responsive layout, and Lucide for icons. Compose components with React. Place interactive icons inside a shared shadcn control with an accessible label.

## How to build a screen

1. Reuse an existing shadcn component. Compose screens and feature components in `apps/app/src`. Keep reusable variants, accessibility behavior and primitive implementations in the shared UI package.
2. If a component is missing, run `npx shadcn@latest add <name>` from `apps/app`. Review the generated diff, preserve existing variants and use the repository’s theme tokens. Extend a shared shadcn primitive when a new variant is needed. Moving a hand-built widget into the shared directory does not make it shadcn.
3. Use `Button asChild` for router links and external anchors, `NativeSelect` with `NativeSelectOption` for selects, `Collapsible` for disclosures, and `Dialog`, `AlertDialog` or `Sheet` for overlays. Put click, drag and keyboard actions on shared components. Use shadcn inputs for document edits, including the shared inline `Textarea` variant.
4. Never build controls with raw HTML, clickable layout elements, direct Radix imports in app code, browser alert/confirm/prompt calls, imperative DOM widgets or another component library. Do not copy component styles into a page or bypass the checks.

## Narrow exceptions

- TanStack Start, Router, Query and Table handle routing, state, data, sorting and filtering. Render the navigation, table and every user-facing control through shadcn.
- Semantic HTML for layout, headings, prose and form containers is fine. Layout elements must stay noninteractive.
- Saved HTML, résumé print templates and PDF previews may preserve their document markup. Selection, highlighting, scrolling and printing may use browser APIs. Any interactive UI added to those documents still uses shared shadcn controls. Browser-owned file pickers and tab-close warnings remain native.

These exceptions cover infrastructure and content only. Every control that Job Applier owns must use shadcn.

## Styling and enforcement

- Every colour, radius and font comes from `packages/theme/theme.css` tokens. Change the preset files in `packages/theme/themes`. Never edit generated `theme.css` or add literal colours.
- User-visible strings go through `m.*()` and external data through `asI18n()`. Keep layout classes flow-relative (`ms-*`, `pe-*`, `start-*`, `text-start`) for RTL.
- Run `bun run lint` in both the root and `apps/app` after frontend changes. The shadcn linter checks styling. [The control audit](apps/app/test/controls.test.mjs) checks app source for raw controls, unwrapped links, native prompts and direct primitive imports. It also runs before the root build. Fix violations at their source. Never add disable comments or weaken the guard to pass a build.
- Check keyboard access, focus and behavior in the running app. A passing lint result alone cannot establish that every runtime interaction uses shared controls.

## Checks before you stop

Run these and fix every failure; they are the rules, there is no other rulebook.

- `pikku all`, then `bun run tsc` in `apps/app`. Fix every error; never say the checks pass while `tsc` fails.
- `bun run lint` in `apps/app` (shadcn rules, and `react/jsx-no-literals` for strings that skipped `m.*()`).
- `pikku i18n list`: no locale is missing a key or has anything left to translate (`pikku i18n sync` adds missing keys).
- `pikku validate`.

## First run

`bun install` (the `bunfig.toml` pins the hoisted linker; the isolated one installs two copies of vite and every
page 404s silently), then `pikku all`, `pikku db generate`, `pikku db migrate`, then `bun run dev`.
The template ships no migrations: commit the `db/sqlite` files `db generate` writes. After code starts using a new
service, run it again, since it only writes tables for the services the project reaches.
Dev needs a restart after adding a function.

## Routing

Three fixed slots: `/api` (the API, Better Auth under `/api/auth/*`), `/app` (every signed-in screen,
`app.orders.$orderId.tsx` style files under `apps/app/src/routes`) and `/` (the marketing page; the starter
redirects to `/app`). The `app.tsx` layout gates everything nested under it with `beforeLoad`; auth screens use the
non-nested `app_.auth.login.tsx` form so they stay outside the gate. A route file with children is a layout and must
render `<Outlet />`; put a list in `app.orders.index.tsx`.

## Navigation and the phone

`useNavItems()` in `src/components/layout/nav.tsx` is the one place navigation is defined; add a screen there and it
shows in the desktop sidebar (`NavList`) and in the phone's bottom bar (`MobileTabBar`), both mounted by `AppShell`.

## Virtual users

`packages/functions/src/definitions/virtual-users.ts` declares the people. Replace the shipped `visitor` placeholder in four edits:
the `defineVirtualUsers` call, `pikku.config.json` (`scenarios` virtual users), and the two shipped scenarios
(`test/scenarios/every-page-loads`, `signed-in-virtual-user-reaches-the-app`), which name `virtualUsers.visitor` literally
(`sed -i '' 's/virtual-users.visitor/virtual-users.<id>/g' packages/functions/test/scenarios/*.ts`).

## Scenarios

Inline zod schemas on functions must be exported consts (PKU489). Local virtual user sign-in grants no virtual user roles; a
scoped RPC 403s until the role row exists (see the pikku-scenario skill).
