import { Link } from '@tanstack/react-router'
import { Download } from 'lucide-react'
import { useContext, useEffect } from 'react'
import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'
import { PendingSaveContext } from '@/lib/desktop'
import { inMacApp, reportUnsaved, useUpdates } from '@/lib/updates'
import { UpdatePanel } from './UpdatePanel'

/** The version in the header, or that a new one waits. Both lead to Settings. */
export function UpdateLink() {
  const { installed, show } = useUpdates()
  const unsaved = useContext(PendingSaveContext)
  useEffect(() => {
    reportUnsaved(unsaved)
    return () => reportUnsaved(false)
  }, [unsaved])
  return (
    <Button asChild size="sm" variant={show ? 'secondary' : 'ghost'} title={m.update__title()}>
      <Link to="/app/settings" search={{ focus: 'updates' }}>
        {show && <Download aria-hidden />}
        {show
          ? m.update__available()
          : installed
            ? m.update__version({ version: installed })
            : m.update__title()}
      </Link>
    </Button>
  )
}

/** Updates in Settings: what is new, and the button that installs it. */
export function AppUpdates() {
  const { update, ask, latest, available, show, defer } = useUpdates()
  const unsaved = useContext(PendingSaveContext)
  return (
    <div className="space-y-4">
      {update ? (
        <UpdatePanel update={update} ask={ask} unsaved={unsaved} />
      ) : (
        !inMacApp() && (
          <p role="status">
            {available && latest ? m.update__elsewhere({ version: latest }) : m.update__app_only()}
          </p>
        )
      )}
      {show && (
        <Button variant="ghost" size="sm" onClick={defer}>
          {m.update__later()}
        </Button>
      )}
    </div>
  )
}
