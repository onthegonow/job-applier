import { useQuery } from '@tanstack/react-query'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'

const readRemarks = () => desktop.post('/editor/remarks', {})
type Remark = Awaited<ReturnType<typeof readRemarks>>['remarks'][number]

/** What assistants noticed beside their answers. Every reader shares one request. */
export const useRemarks = () =>
  useQuery({ queryKey: ['remarks'], queryFn: readRemarks, refetchInterval: 15_000 }).data
    ?.remarks ?? []

/** Pages can influence these words, so they are plain text: no links and nothing to press. */
export function RemarkLine({ remark }: { remark: Remark }) {
  return (
    <p className="text-sm wrap-anywhere text-muted-foreground">
      <span className="font-medium">{m[`remark__${remark.kind}`]()}</span> {asI18n(remark.text)}
    </p>
  )
}

/** The remarks that belong to one request, beside its status. */
export function RequestRemarks({ requestId }: { requestId: string }) {
  const own = useRemarks().filter(({ taskId }) => taskId === requestId)
  return own.map((remark) => <RemarkLine key={remark.key} remark={remark} />)
}
