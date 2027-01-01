import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { I18nString } from '@pikku/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'
import { whatFailed } from '@/lib/preview'
import { useView } from '@/lib/views'

type Moved = { location: { pdfOpenParams: string } }
/**
 * The parts used here of Mozilla's complete PDF.js viewer. `public/pdfjs` is its official release,
 * pdfjs-6.5.438-dist.zip from github.com/mozilla/pdf.js, unchanged. Left out are source maps, the
 * sample PDF, the debugger and the other languages. To update it, replace the folder.
 */
type Viewer = {
  initializedPromise: Promise<void>
  initialBookmark: string | null
  open: (file: { data: Uint8Array }) => Promise<void>
  eventBus: {
    on(name: 'scalechanging', then: (at: { scale: number; presetValue?: string }) => void): void
    on(name: 'updateviewarea', then: (at: Moved) => void): void
    off(name: 'updateviewarea', then: (at: Moved) => void): void
  }
  pdfLinkService: { externalLinkEnabled: boolean }
}
type ViewerWindow = Window & {
  PDFViewerApplication: Viewer
  PDFViewerApplicationOptions: { setAll: (options: Record<string, unknown>) => void }
}

/** A zoom as the viewer names it: in percent, or by what it fits. */
const readZoom = (saved: unknown) =>
  typeof saved === 'string' && /^(?:page-(?:actual|fit|height|width)|\d+(?:\.\d+)?)$/.test(saved)
    ? saved
    : 'auto'

/** Only looking: nothing here changes, saves, prints or opens a file. */
const options = (zoom: string) => ({
  defaultZoomValue: zoom,
  annotationEditorMode: -1,
  annotationMode: 1,
  disablePreferences: true,
  enableScripting: false,
  localeProperties: { lang: 'en-US' },
  supportsDownloading: false,
  supportsPrinting: false,
  viewerCssTheme: document.documentElement.classList.contains('dark') ? 2 : 1,
  viewOnLoad: 1,
})

/** Where the person was in each document, for when its PDF is replaced or opened again. */
const places = new Map<string, string>()

/** The viewer has no options for these. */
function fitToPanel(page: Window) {
  const overlay = page.document.createElement('link')
  overlay.rel = 'stylesheet'
  overlay.href = import.meta.env.BASE_URL + 'pdfjs-overlay.css'
  page.document.head.append(overlay)
  // Opening another file, and the sidebar of a document of a page or two.
  const unused = ['secondaryOpenFile', 'viewBookmark', 'viewBookmarkSeparator']
  for (const id of [...unused, 'viewsManagerToggleButton'])
    page.document.getElementById(id)?.classList.add('hidden')
  for (const name of ['dragover', 'drop'])
    page.addEventListener(
      name,
      (event) => {
        event.preventDefault()
        event.stopPropagation()
      },
      true,
    )
  page.addEventListener(
    'keydown',
    (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o') {
        event.preventDefault()
        event.stopPropagation()
      }
    },
    true,
  )
}

/**
 * The PDF that an export would make, in Mozilla's viewer. After a change the last PDF stays, marked,
 * until the new one is there.
 */
export function PdfPreview({
  title,
  id,
  version,
  print,
}: {
  title: I18nString
  /** Tells one document from another. */
  id: string
  /** Changes with the saved text. Left out while an edit is not saved yet. */
  version?: string
  print: () => Promise<{ base64: string }>
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [picked, pickZoom] = useView('pdf:zoom', readZoom)
  // For the viewer's own events, which come between renders.
  const zoom = useRef(picked)
  const [viewer, setViewer] = useState<Viewer>()
  const [shown, setShown] = useState<string>()
  const [broken, setBroken] = useState(false)
  const client = useQueryClient()
  const { data, error, isPlaceholderData, isFetching, refetch } = useQuery({
    queryKey: ['pdf-preview', id, version],
    queryFn: print,
    enabled: !!version,
    // The newest PDF of this document, also when the page around it was built again.
    placeholderData: () =>
      client
        .getQueryCache()
        .findAll({ queryKey: ['pdf-preview', id] })
        .filter(({ state }) => state.data)
        .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)[0]?.state.data as
        | { base64: string }
        | undefined,
    retry: false,
    staleTime: Infinity,
    gcTime: 600_000,
  })
  const pdf = data?.base64
  useLayoutEffect(() => {
    let gone = false
    const loaded = (event: Event) => {
      const page = (event as CustomEvent<{ source: ViewerWindow }>).detail.source
      if (page !== frame.current?.contentWindow) return
      page.PDFViewerApplicationOptions.setAll(options(zoom.current))
      const app = page.PDFViewerApplication
      void app.initializedPromise.then(() => {
        if (gone) return
        fitToPanel(page)
        app.pdfLinkService.externalLinkEnabled = false
        app.eventBus.on('scalechanging', ({ scale, presetValue }) => {
          const next = presetValue ?? String(Math.round(scale * 10_000) / 100)
          if (next === zoom.current) return
          zoom.current = next
          pickZoom(next)
        })
        setViewer(app)
      })
    }
    document.addEventListener('webviewerloaded', loaded)
    return () => {
      gone = true
      document.removeEventListener('webviewerloaded', loaded)
    }
  }, [pickZoom])
  const opening = useRef(Promise.resolve())
  useEffect(() => {
    if (!viewer || !pdf) return
    let late = false
    opening.current = opening.current.then(async () => {
      if (late) return
      const page = frame.current?.contentWindow as ViewerWindow | null | undefined
      page?.PDFViewerApplicationOptions.setAll({ defaultZoomValue: zoom.current })
      // The same place in the same document as before the change. The zoom holds for all of them.
      viewer.initialBookmark =
        places.get(id)?.replace(/zoom=[^,&]*/, 'zoom=' + zoom.current) ?? null
      try {
        await viewer.open({ data: Uint8Array.from(atob(pdf), (char) => char.charCodeAt(0)) })
        if (late) return
        setBroken(false)
        setShown(pdf)
      } catch {
        if (!late) setBroken(true)
      }
    })
    return () => {
      late = true
    }
  }, [viewer, pdf, id])
  useEffect(() => {
    const moved = ({ location }: Moved) => places.set(id, location.pdfOpenParams.slice(1))
    viewer?.eventBus.on('updateviewarea', moved)
    return () => viewer?.eventBus.off('updateviewarea', moved)
  }, [viewer, id])
  const failed = !!error || broken
  const waiting = !version || isFetching || isPlaceholderData || shown !== pdf
  return (
    <div className="flex size-full min-h-0 flex-col">
      {failed && !isFetching ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 p-2 text-sm">
          <span className="text-destructive">{whatFailed(error, m.pdf__failed())}</span>
          {shown && m.pdf__before()}
          <Button size="sm" variant="outline" onClick={() => void refetch()}>
            {m.job__retry()}
          </Button>
        </div>
      ) : (
        waiting && (
          <p role="status" className="p-2 text-sm text-muted-foreground">
            {shown ? m.pdf__updating() : m.pdf__making()}
          </p>
        )
      )}
      {/* Scripts are Mozilla's own. It cannot open windows, save files, print or leave the page. */}
      <iframe
        ref={frame}
        title={title}
        src={import.meta.env.BASE_URL + 'pdfjs/web/viewer.html?file='}
        sandbox="allow-scripts allow-same-origin"
        className="min-h-0 w-full flex-1 border-0"
      />
    </div>
  )
}
