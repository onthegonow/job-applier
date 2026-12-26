import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Eye } from 'lucide-react'
import { Toaster, toast } from '@project/blocks/ui/sonner'
import { m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { leavesPreview } from '@/lib/preview'

export const showPreviewRefusal = () =>
  toast.info(m.mac__previewRefused(), { id: 'preview-refusal' })

export function PreviewBanner() {
  const { data } = useQuery({
    queryKey: ['preview'],
    queryFn: () => desktop.post('/editor/preview', {}),
    staleTime: Infinity,
  })
  const preview = data?.preview === true
  useEffect(() => {
    if (!preview) return
    const stop = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null
      if (!(link instanceof HTMLAnchorElement)) return
      const target = event.type === 'auxclick' || event.metaKey ? '_blank' : link.target
      if (!leavesPreview(link.href, target, window.location.href)) return
      event.preventDefault()
      event.stopPropagation()
      showPreviewRefusal()
    }
    const open = window.open
    window.open = () => {
      showPreviewRefusal()
      return null
    }
    document.addEventListener('click', stop, true)
    document.addEventListener('auxclick', stop, true)
    // Saved listings and portraits can name remote images. Keep those requests on the Mac too.
    const policy = document.createElement('meta')
    policy.httpEquiv = 'Content-Security-Policy'
    policy.content = "img-src 'self' data: blob:; media-src 'self' data: blob:; form-action 'self'"
    document.head.append(policy)
    return () => {
      window.open = open
      document.removeEventListener('click', stop, true)
      document.removeEventListener('auxclick', stop, true)
      policy.remove()
    }
  }, [preview])
  if (!preview) return null
  return (
    <>
      <p
        role="status"
        className="flex shrink-0 items-center justify-center gap-2 border-b bg-secondary px-3 py-2 text-sm font-medium text-secondary-foreground"
      >
        <Eye aria-hidden className="size-4" />
        {m.mac__previewBanner()}
      </p>
      <Toaster position="bottom-center" />
    </>
  )
}
