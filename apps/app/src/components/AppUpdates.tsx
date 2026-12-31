import { useContext } from 'react'
import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'
import { PendingSaveContext } from '@/lib/desktop'
import { inMacApp, useUpdates } from '@/lib/updates'
import { UpdatePanel } from './UpdatePanel'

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
