import { Outlet } from '@tanstack/react-router'
import { BriefcaseBusiness, HardDrive } from 'lucide-react'
import { m } from '@/i18n/messages'
import { MobileTabBar, NavList, useNavItems } from './layout/nav'

export function AppShell() {
  const items = useNavItems()
  return (
    <div className="flex h-dvh flex-col bg-muted">
      <header className="flex items-center gap-6 border-b bg-background px-5 py-3">
        <span className="flex items-center gap-2 font-heading text-lg font-semibold tracking-tight">
          <BriefcaseBusiness className="size-5" />
          {m.app__name()}
        </span>
        <div className="hidden md:block">
          <NavList items={items} />
        </div>
        <span className="ms-auto flex items-center gap-2 text-xs text-muted-foreground">
          <HardDrive className="size-4" />
          {m.local__label()}
        </span>
      </header>
      <main className="min-h-0 flex-1 overflow-auto px-3 pb-20 md:px-6 md:pb-3">
        <Outlet />
      </main>
      <MobileTabBar items={items} />
    </div>
  )
}
